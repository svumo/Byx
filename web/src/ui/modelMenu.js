// The one model picker (New chat, the quick window, a chat's model chip): lib/modelList.js in a popover, with search for long lists, Refresh and when the list was read.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { popover, closeMenu, placeBox } from "../components.js";
import { listFor, onLists, askList, modelRows, updatedText, SEARCH_ABOVE } from "../lib/modelList.js";

let openAt = null;

/**
 * link: { origin, send } for the Server the account is on, or null (an older one: the built-in rows only, no Refresh).
 * fallback: [[id, label]] shown before a list arrives. onPick(id, label).
 */
export function openModelMenu(anchor, { link = null, account = "", fallback = [], current = "", onPick }) {
  if (openAt === anchor) { closeMenu(true); return; }      // a second press on the same button closes it
  const list = () => (link && listFor(link.origin, account)) || { source: "builtin", fetchedAt: 0, defaults: fallback.map(([id, label]) => ({ id, label })), models: [] };
  let query = "", waiting = false;
  const search = h("input", { class: "mm-search", type: "search", placeholder: "Search models", "aria-label": "Search models", autocomplete: "off" });
  const rows = h("div", { class: "mm-rows", role: "listbox", "aria-label": "Model" });
  const foot = h("div", { class: "mm-foot" });
  const box = h("div", { class: "mm" }, search, rows, foot);
  const options = () => [...box.querySelectorAll("button.mm-row:not([disabled])")];
  function draw() {
    const l = list(), at = document.activeElement && box.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    search.hidden = l.defaults.length + l.models.length <= SEARCH_ABOVE;
    clear(rows);
    for (const r of modelRows(l, { current, query })) {
      if (r.head) { rows.append(h("div", { class: "menu-title" }, r.head)); continue; }
      rows.append(h("button", { type: "button", class: "mm-row", role: "option", "aria-selected": r.selected ? "true" : "false", "aria-disabled": r.disabled ? "true" : null, disabled: r.disabled ? true : null, "data-id": r.id, "data-value": r.id,
        onClick: () => { closeMenu(true); onPick(r.id, r.label); } },
        h("span", { class: "mm-ck", "aria-hidden": "true" }, r.selected ? icon("check", 14) : null),
        h("span", { class: "mm-l" }, r.label, r.why || r.note ? h("small", null, r.why || r.note) : null)));
    }
    if (!rows.firstChild) rows.append(h("div", { class: "menu-note" }, "No model matches"));
    clear(foot);
    if (link) put(foot, h("button", { type: "button", class: "mm-row mm-refresh", "data-id": "", onClick: () => { waiting = true; link.send({ type: "v2_models_refresh", account }); draw(); } },
      h("span", { class: "mm-ck", "aria-hidden": "true" }), h("span", { class: "mm-l" }, waiting ? "Refreshing…" : "Refresh", h("small", null, updatedText(l)))));
    if (at != null) { const n = options().find((x) => x.dataset.id === at); if (n) n.focus({ preventScroll: true }); }
  }
  search.addEventListener("input", () => { query = search.value; draw(); });
  box.addEventListener("keydown", (e) => {
    const all = options(), i = all.indexOf(document.activeElement), go = (j) => { e.preventDefault(); const n = all[(j + all.length) % all.length]; if (n) n.focus(); };
    if (e.key === "ArrowDown") return go(i + 1);
    if (e.key === "ArrowUp") return go(i < 0 ? all.length - 1 : i - 1);
    if (e.key === "Enter" && document.activeElement === search) { e.preventDefault(); if (all[0]) all[0].click(); return; }
    if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== search && !search.hidden) search.focus();      // typing goes to the search box
  });
  // a list that arrives while open can be longer: the box is measured and placed again
  function place() {
    const pop = box.parentElement; if (!pop || !anchor.getBoundingClientRect) return;
    pop.style.maxHeight = "";
    const p = placeBox(anchor.getBoundingClientRect(), pop.offsetWidth, pop.offsetHeight, innerWidth, innerHeight);
    pop.style.maxHeight = p.maxHeight + "px"; pop.style.top = p.top + "px"; pop.style.left = p.left + "px";
  }
  const off = onLists(() => { waiting = false; draw(); place(); });
  draw();
  popover(anchor, box, { label: "Model", cls: "menu mm-pop", onClose: () => { off(); openAt = null; } });
  openAt = anchor;
  const first = box.querySelector('button.mm-row[aria-selected="true"]') || options()[0]; if (first) first.focus({ preventScroll: true });
  askList(link, account, true);
}
