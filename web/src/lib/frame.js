// Drags that change the layout (the sidebar and details panel edges, the split view's dividers, the details panel's own dividers) write at most once a frame,
// and work that is costly at every size step (a terminal refitting its grid and telling the server its new size) waits until the drag ends.
// Owner report 2026-11-30: dragging the sidebar edge lagged with four split windows open.

const raf = (f) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(f) : setTimeout(f, 16));
const caf = (id) => (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame(id) : clearTimeout(id));

/** fn(...args) runs once on the next frame with the last args pushed before it; flush() runs a waiting call now, cancel() drops it. */
export function perFrame(fn) {
  let args = null, id = 0;
  const run = () => { id = 0; const a = args; args = null; if (a) fn(...a); };
  return {
    push(...a) { args = a; if (!id) id = raf(run); },
    flush() { if (id) { caf(id); id = 0; } run(); },
    cancel() { if (id) { caf(id); id = 0; } args = null; },
  };
}

let drags = 0;
const waiting = new Set();
/** A layout drag in progress: begin() on pointerdown, end() on release; after(fn) runs fn now, or once when the last drag ends (the same fn only once). */
export const layoutDrag = {
  begin() { drags++; },
  end() {
    if (drags > 0) drags--;
    if (drags) return;
    const fs = [...waiting]; waiting.clear();
    for (const f of fs) { try { f(); } catch { /* one refit failing does not stop the others */ } }
  },
  active: () => drags > 0,
  after(fn) { if (drags) waiting.add(fn); else fn(); },
};
