// The one model picker (New chat, the quick window, a chat's model chip): lib/modelList.js in a popover, with search for long lists, Refresh and when the list was read.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { popover, closeMenu } from "../components.js";
import { listFor, onLists, askList, refreshList, modelRows, fallbackList, updatedText, SEARCH_ABOVE } from "../lib/modelList.js";

let openAt = null;

/**
 * link: { origin, send, readOnly? } for the Server the account is on, or null (an older one: the built-in rows only, no Refresh). readOnly: Refresh is off, and says so.
 * fallback: [[id, label]] shown before a list arrives. onPick(id, label).
 */
export function openModelMenu(anchor, { link = null, account = "", fallback = [], current = "", running = "", onPick }) {
  if (openAt === anchor) { closeMenu(true); return; }      // a second press on the same button closes it
  const list = () => (link && listFor(link.origin, account)) || fallbackList(fallback);
  let query = "", waiting = false, why = "", stop = () => {};      // why: how the last Refresh failed
  const open = new Set();      // the groups opened in this menu; forgotten when it closes
  const search = h("input", { class: "mm-search", type: "search", placeholder: "Search models", "aria-label": "Search models", autocomplete: "off" });
  const rows = h("div", { class: "mm-rows", role: "listbox", "aria-label": "Model" });
  const foot = h("div", { class: "mm-foot" });
  const box = h("div", { class: "mm" }, search, rows, foot);
  const options = () => [...box.querySelectorAll("button.mm-row")].filter((n) => !n.disabled);
  // Rows are kept by id and changed in place: a list arriving while the menu is open must not swap what is under the pointer or move the scroll.
  const kept = new Map(), keep = (key, make) => kept.get(key) || (kept.set(key, make()), kept.get(key));
  const modelRow = (r) => {
    const el = keep((r.pinned ? "p:" : "r:") + r.id, () => {
      const n = h("button", { type: "button", class: "mm-row", role: "option", "data-id": r.id, "data-value": r.id, onClick: () => { closeMenu(true); onPick(r.id, n.pickLabel); } });
      return n;
    });
    const sig = JSON.stringify([r.label, r.why || r.note, r.selected, r.disabled]);
    if (el.sig !== sig) {
      el.sig = sig; el.pickLabel = r.label; el.disabled = !!r.disabled;
      el.setAttribute("aria-selected", r.selected ? "true" : "false");
      if (r.disabled) el.setAttribute("aria-disabled", "true"); else el.removeAttribute("aria-disabled");
      clear(el); put(el, h("span", { class: "mm-ck", "aria-hidden": "true" }, r.selected ? icon("check", 14) : null), h("span", { class: "mm-l" }, r.label, r.why || r.note ? h("small", null, r.why || r.note) : null));
    }
    return el;
  };
  const groupRow = (r) => {
    const el = keep("g:" + r.group, () => {
      const n = h("button", { type: "button", class: "mm-row mm-group", "data-group": r.group, onClick: () => {
        if (!open.delete(r.group)) open.add(r.group);
        draw();
        // a group row at the foot of a full list would open out of sight: show its first model, and move no further
        const first = open.has(r.group) && n.nextElementSibling, over = first ? first.getBoundingClientRect().bottom - rows.getBoundingClientRect().bottom : 0;
        if (over > 0) rows.scrollTop += over;
      } });
      return n;
    });
    const sig = JSON.stringify([r.count, r.open]);
    if (el.sig !== sig) {
      el.sig = sig; el.setAttribute("aria-expanded", r.open ? "true" : "false");
      clear(el); put(el, h("span", { class: "mm-ck", "aria-hidden": "true" }, icon("chevron", 12)), h("span", { class: "mm-l" }, r.group), h("span", { class: "mm-n" }, String(r.count)));
    }
    return el;
  };
  const refreshText = document.createTextNode(""), updated = h("small", null);
  const refresh = link && h("button", { type: "button", class: "mm-row mm-refresh", "data-id": "", disabled: !!link.readOnly, onClick: () => { if (waiting) return; waiting = true; why = ""; stop = refreshList(link, account, (x) => { waiting = false; why = x; draw(); }); draw(); } },
    h("span", { class: "mm-ck", "aria-hidden": "true" }), h("span", { class: "mm-l" }, refreshText, updated));
  if (refresh) foot.append(refresh);
  function draw() {
    const l = list(), at = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
    search.hidden = l.defaults.length + l.models.length <= SEARCH_ABOVE;
    const want = modelRows(l, { current, running, query, open }).map((r) => (r.group ? groupRow(r) : modelRow(r)));
    if (!want.length) want.push(keep("none", () => h("div", { class: "menu-note" }, "No model matches")));
    for (const n of [...rows.children]) if (!want.includes(n)) n.remove();
    want.forEach((n, i) => { if (rows.children[i] !== n) rows.insertBefore(n, rows.children[i] || null); });
    refreshText.textContent = waiting ? "Refreshing…" : "Refresh"; updated.textContent = [link && link.readOnly ? "Read only" : why, updatedText(l)].filter(Boolean).join(" · ");
    if (at && document.activeElement !== at && box.contains(at)) at.focus({ preventScroll: true });
  }
  search.addEventListener("input", () => { query = search.value; draw(); });
  box.addEventListener("keydown", (e) => {
    const all = options(), i = all.indexOf(document.activeElement), go = (j) => { e.preventDefault(); const n = all[(j + all.length) % all.length]; if (n) n.focus(); };
    if (e.key === "ArrowDown") return go(i + 1);
    if (e.key === "ArrowUp") return go(i < 0 ? all.length - 1 : i - 1);
    const g = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.group;
    if (g && (e.key === "ArrowRight" || e.key === "ArrowLeft")) { e.preventDefault(); if ((e.key === "ArrowRight") !== open.has(g)) document.activeElement.click(); return; }
    if (e.key === "Enter" && document.activeElement === search) { e.preventDefault(); if (all[0]) all[0].click(); return; }
    if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== search && !search.hidden) search.focus();      // typing goes to the search box
  });
  // Placed once, from the chip as it is at the press: the box is pinned by the edge next to the chip and grows or shrinks away from it, so nothing moves
  // later (a list arriving, a search narrowing it, the chip redrawn with another name). The side is chosen for a list that can still grow.
  function pin() {
    const pop = box.parentElement; if (!pop || !anchor.getBoundingClientRect) return;
    const touch = typeof matchMedia === "function" && matchMedia("(max-width: 899px), (pointer: coarse)").matches, gap = touch ? 4 : 6, edge = touch ? 6 : 8;      // from the chip, and from the window's edge (components.css .mm-pop)
    const r = anchor.getBoundingClientRect(), down = innerHeight - r.bottom - gap - edge, up = r.top - gap - edge;
    const grows = link || list().models.length;      // a list still to arrive, or a group still to open
    const above = down < Math.max(pop.scrollHeight, grows ? Math.min(innerHeight * 0.52, 420) + 90 : 0) && up > down;
    pop.style.maxHeight = Math.max(120, above ? up : down) + "px";
    pop.style.top = above ? "auto" : r.bottom + gap + "px"; pop.style.bottom = above ? innerHeight - r.top + gap + "px" : "auto";
    pop.dataset.side = above ? "top" : "bottom";
  }
  const off = onLists(() => draw());
  draw();
  popover(anchor, box, { label: "Model", cls: "menu mm-pop", onClose: () => { off(); stop(); openAt = null; } });
  pin();
  openAt = anchor;
  const first = box.querySelector('button.mm-row[aria-selected="true"]') || options()[0]; if (first) first.focus({ preventScroll: true });
  askList(link, account, true);
}
