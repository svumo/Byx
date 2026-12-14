// A drag handle on the edge of the sidebar or the details panel. Pointer events (mouse, pen and touch), with pointer capture so the drag survives the
// pointer leaving the 8px strip. The width is applied live as a CSS variable on the app element and the handles,
// at most once a frame (lib/frame.js); it is saved once, when the drag ends.
// Keyboard: a focused handle takes the arrow keys (Shift = bigger step) and Home (reset). Double click resets. The maths is lib/layout.js (tested).
import { h } from "../lib/dom.js";
import { LIMITS, clampWidth, dragWidth, dragHides, keyWidth } from "../lib/layout.js";
import { perFrame, layoutDrag } from "../lib/frame.js";

const VAR = { sidebar: "--sidebar-w", panel: "--panel-w" };

/** Every write of a layout width goes through here: onto .app, and inline onto each edge handle and the details panel (its direct .rz and .panel
 *  children). The widths do not inherit (shell.css), and WebKit (macOS) does not update a child's `--x: inherit` of such a property when .app's value
 *  changes: a handle that only took them from .app stayed at the old edge after a drag, and the slide-over panel kept an old width. */
export function setWidthVar(app, name, px) {
  const v = px + "px";
  app.style.setProperty(name, v);
  for (const el of app.children) if (el.classList.contains("rz") || el.classList.contains("panel")) el.style.setProperty(name, v);
}

/** opts: { kind: "sidebar" | "panel", app: the .app element, getWidth(): current width, onCommit(width): save it, onHide(): the sidebar was dragged shut } */
export function createResizer({ kind, app, getWidth, onCommit, onHide = () => {} }) {
  const L = LIMITS[kind];
  let startX = 0, startW = 0, live = 0;
  const apply = (w) => { live = w; setWidthVar(app, VAR[kind], w); el.setAttribute("aria-valuenow", String(w)); };
  const el = h("div", {
    class: "rz " + (kind === "sidebar" ? "rz--sb" : "rz--pn"), role: "separator", "aria-orientation": "vertical", tabindex: "0",
    "aria-label": kind === "sidebar" ? "Resize the sidebar" : "Resize the details panel", title: kind === "sidebar" ? "Drag to resize, drag all the way left to hide, double click to reset" : "Drag to resize, double click to reset",
    "aria-valuemin": String(L.min), "aria-valuemax": String(L.max), "aria-valuenow": String(L.def),
  });
  el.addEventListener("pointerdown", (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch {}
    startX = e.clientX; startW = getWidth(); live = startW;
    // A narrow window holds the panel back from its saved width (shell.css --panel-eff): the drag starts from what is on screen, so the edge follows the pointer.
    if (kind === "panel") { const pe = app.querySelector(".panel"), w = pe && pe.getBoundingClientRect().width; if (w > 0) { startW = clampWidth("panel", w); live = startW; } } app.classList.add("app--resizing"); el.classList.add("rz--drag"); layoutDrag.begin();
  });
  const step = perFrame((x) => {
    apply(dragWidth(kind, startW, x - startX));
    app.classList.toggle("app--rz-hide", dragHides(kind, startW, x - startX));      // past the limit: the sidebar dims, letting go folds it
  });
  el.addEventListener("pointermove", (e) => { if (el.classList.contains("rz--drag")) step.push(e.clientX); });
  const end = (e) => {
    if (!el.classList.contains("rz--drag")) return;
    step.flush();      // the last move counts
    el.classList.remove("rz--drag"); app.classList.remove("app--resizing"); try { el.releasePointerCapture(e.pointerId); } catch {}
    const fold = app.classList.contains("app--rz-hide"); app.classList.remove("app--rz-hide");
    if (fold) { apply(startW); onHide(); layoutDrag.end(); return; }      // the width it had stays saved; the sidebar comes back at it
    if (live !== startW) onCommit(live);
    layoutDrag.end();
  };
  el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
  el.addEventListener("dblclick", () => { apply(L.def); onCommit(L.def); });
  el.addEventListener("keydown", (e) => {
    const w = keyWidth(kind, getWidth(), e.key, e.shiftKey); if (w == null) return;
    e.preventDefault(); apply(w); onCommit(w);
  });
  return { el, set: (w) => { el.setAttribute("aria-valuenow", String(w)); } };
}
