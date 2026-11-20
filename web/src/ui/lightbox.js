// A full-screen image viewer: wheel / buttons / double click zoom, drag to pan, pinch on touch. Close with x, Escape or a click on the dark area.
//   const { close } = openLightbox(src, { alt });
//   onClick: lightboxClick(src, alt)    for a link that keeps its href (middle click / open in new tab still work): only a plain left click opens the viewer
// The maths is lib/zoom.js (tested). The CSP allows only same-origin and data: image sources, so `src` must be one of those: never a blob: URL.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import * as Z from "../lib/zoom.js";

let current = null;

export function openLightbox(src, { alt = "" } = {}) {
  if (current) current.close();
  const returnTo = typeof document !== "undefined" ? document.activeElement : null;
  let v = Z.reset(), lastTap = 0, moved = 0, dist0 = 0;
  const pts = new Map();

  const img = h("img", { class: "lb-img", src, alt, draggable: "false" });
  const stage = h("div", { class: "lb-stage" }, img);
  const pct = h("span", { class: "lb-pct", "aria-live": "polite" }, "100%");
  const btn = (name, label, fn, cls = "") => h("button", { class: "iconbtn lb-btn " + cls, type: "button", "aria-label": label, title: label, onClick: fn }, icon(name, 20));
  const closeBtn = btn("x", "Close", () => close());
  const bar = h("div", { class: "lb-bar" }, btn("minus", "Zoom out", () => set(Z.step(v, -1))), pct, btn("plus", "Zoom in", () => set(Z.step(v, +1))), btn("undo", "Reset zoom", () => set(Z.reset())), closeBtn);
  const root = h("div", { class: "lb", role: "dialog", "aria-modal": "true", "aria-label": alt ? "Image: " + alt : "Image preview" }, stage, bar);

  const box = () => ({ iw: img.offsetWidth, ih: img.offsetHeight, sw: stage.clientWidth, sh: stage.clientHeight });
  const off = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) }; };
  function set(next) { v = Z.pan(next, 0, 0, box()); img.style.transform = "translate(" + v.x + "px, " + v.y + "px) scale(" + v.z + ")"; pct.textContent = Z.label(v); stage.classList.toggle("lb--zoomed", v.z > 1); }

  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1, p = off(e);
    set(Z.zoomAt(v, v.z * Math.exp(-e.deltaY * unit * 0.0016), p.x, p.y));
  }, { passive: false });
  stage.addEventListener("dblclick", (e) => { const p = off(e); set(Z.toggle(v, p.x, p.y)); });
  stage.addEventListener("pointerdown", (e) => {
    if (e.button != null && e.button !== 0) return;
    try { stage.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0;
    if (pts.size === 2) { const [a, b] = [...pts.values()]; dist0 = Math.hypot(a.x - b.x, a.y - b.y); }
    stage.classList.add("lb--grab");
  });
  stage.addEventListener("pointermove", (e) => {
    const was = pts.get(e.pointerId); if (!was) return;
    const now = { x: e.clientX, y: e.clientY }; pts.set(e.pointerId, now);
    if (pts.size >= 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), r = stage.getBoundingClientRect();
      set(Z.pinch(v, dist0, d, (a.x + b.x) / 2 - (r.left + r.width / 2), (a.y + b.y) / 2 - (r.top + r.height / 2))); dist0 = d; moved = 99; return;
    }
    moved += Math.abs(now.x - was.x) + Math.abs(now.y - was.y);
    if (v.z > 1) set(Z.pan(v, now.x - was.x, now.y - was.y, box()));
  });
  const up = (e) => {
    const had = pts.delete(e.pointerId); if (!pts.size) stage.classList.remove("lb--grab");
    if (!had || pts.size || moved > 6) return;
    // A click on the dark area closes. Pointer capture makes e.target the stage for every click, so test where the click landed against the image's drawn box.
    const r = img.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return close();
    if (e.pointerType === "touch") { const t = Date.now(); if (t - lastTap < 320) { const p = off(e); set(Z.toggle(v, p.x, p.y)); lastTap = 0; } else lastTap = t; }     // double tap
  };
  stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", (e) => { pts.delete(e.pointerId); stage.classList.remove("lb--grab"); });

  // Keys are taken on window, in the capture phase: that runs before any document-level handler, so Escape closes only this viewer and not the dialog it was opened from.
  const key = (e) => {
    const stop = () => { e.stopImmediatePropagation(); e.preventDefault(); };
    if (e.key === "Escape") { stop(); close(); }
    else if (e.key === "+" || e.key === "=") { stop(); set(Z.step(v, +1)); }
    else if (e.key === "-" || e.key === "_") { stop(); set(Z.step(v, -1)); }
    else if (e.key === "0") { stop(); set(Z.reset()); }
    else if (e.key === "Tab") {                                                     // keep focus inside the viewer
      const items = [...bar.querySelectorAll("button")], i = items.indexOf(document.activeElement);
      stop(); items[(i + (e.shiftKey ? items.length - 1 : 1)) % items.length].focus();
    }
  };
  window.addEventListener("keydown", key, true);
  function close() {
    if (current !== api) return;
    window.removeEventListener("keydown", key, true); root.remove(); current = null;
    if (returnTo && typeof returnTo.focus === "function" && document.contains(returnTo)) { try { returnTo.focus(); } catch {} }
  }
  const api = { close, root };
  current = api;
  document.body.append(root);
  closeBtn.focus();
  return api;
}

/** onClick for a link or button that has the image's URL: a plain left click opens the viewer, anything else (middle click, ctrl/cmd, shift) is left to the browser. */
export const lightboxClick = (src, alt = "") => (e) => {
  if (e && (e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
  if (e && e.preventDefault) e.preventDefault();
  openLightbox(src, { alt });
};
