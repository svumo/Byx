// A grip under each sidebar section (ui/sidebar.js), like the destinations' grip: drag up to tuck the section away (its first row stays, e.g. This computer),
// down to stretch it; the section's rows scroll inside. Double click toggles; arrows, Home and End from the keyboard. Heights are kept in this browser.
import { h } from "../lib/dom.js";
import { navHeight, dragNav } from "../lib/layout.js";

export const SEC_H_KEY = "byx.v2.sidebar.secH";

/** redraw: draw the sidebar again (held back while a grip is being dragged, since a redraw would replace the grip). -> { busy(), wrap(id, block, searching) } */
export function createSectionGrips(redraw) {
  let secH = {}; try { const v = JSON.parse(localStorage.getItem(SEC_H_KEY) || "{}"); if (v && typeof v === "object") secH = v; } catch { /* all showing */ }
  let dragging = null, pending = false; const scrollAt = {};
  /** Is a grip being dragged? Then sidebar.draw() waits (call again() after). */
  const busy = () => { if (dragging) pending = true; return !!dragging; };
  /** A section block (its title first) -> the same block with its rows in a body under the title and a grip under that. Left alone while searching or when it has only its title. */
  function wrap(id, block, searching) {
    const kids = [...block.childNodes]; if (kids.length < 2 || searching) return block;
    const body = h("div", { class: "sb-body" }); body.append(...kids.slice(1));
    const grip = h("div", { class: "sb-grip sb-grip--sec", role: "separator", "aria-orientation": "horizontal", tabindex: "0", "aria-label": "Resize this section", title: "Drag up to tuck this section away, down to stretch it (double click toggles)" }, h("span", { class: "sb-grip-pill" }));
    block.append(body, grip);
    const metrics = () => { const first = body.firstElementChild; return { full: body.scrollHeight, min: first ? Math.round(first.offsetHeight + 4) : 0, row: first ? first.offsetHeight + 2 : 32 }; };
    const paint = (v) => { body.style.maxHeight = v == null ? "" : v + "px"; body.classList.toggle("sb-body--short", v != null); };
    const save = (v) => { if (v == null) delete secH[id]; else secH[id] = v; try { localStorage.setItem(SEC_H_KEY, JSON.stringify(secH)); } catch { /* ignore */ } paint(v); };
    paint(secH[id] ?? null); body.scrollTop = scrollAt[id] || 0;
    requestAnimationFrame(() => { const m = metrics(); if (m.full) paint(navHeight(secH[id] ?? null, m.min, m.full)); body.scrollTop = scrollAt[id] || 0; });
    body.addEventListener("scroll", () => { scrollAt[id] = body.scrollTop; }, { passive: true });
    let y0 = 0, h0 = 0, live = null;
    grip.addEventListener("pointerdown", (e) => { if (e.button != null && e.button !== 0) return; e.preventDefault(); try { grip.setPointerCapture(e.pointerId); } catch { /* ignore */ } y0 = e.clientY; h0 = body.getBoundingClientRect().height; live = secH[id] ?? null; dragging = id; grip.classList.add("rz--drag"); });
    grip.addEventListener("pointermove", (e) => { if (dragging !== id) return; const m = metrics(); live = dragNav(h0, e.clientY - y0, m.min, m.full); paint(live); });
    const end = (e) => { if (dragging !== id) return; dragging = null; grip.classList.remove("rz--drag"); try { grip.releasePointerCapture(e.pointerId); } catch { /* ignore */ } save(live); if (pending) { pending = false; redraw(); } };
    grip.addEventListener("pointerup", end); grip.addEventListener("pointercancel", end);
    grip.addEventListener("dblclick", () => { const m = metrics(); save(secH[id] == null ? m.min : null); });
    grip.addEventListener("keydown", (e) => {
      const m = metrics(), cur = secH[id] == null ? m.full : navHeight(secH[id], m.min, m.full) ?? m.full;
      const next = e.key === "ArrowUp" ? dragNav(cur, -m.row, m.min, m.full) : e.key === "ArrowDown" ? dragNav(cur, m.row, m.min, m.full) : e.key === "Home" ? null : e.key === "End" ? m.min : undefined;
      if (next === undefined) return; e.preventDefault(); save(next);
    });
    return block;
  }
  return { busy, wrap };
}
