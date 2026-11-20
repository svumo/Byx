// The zoom and pan maths of the image lightbox (ui/lightbox.js). Pure, so it is tested without a browser (test/v2-lightbox.test.js).
// A view is { z, x, y }: the image is drawn with `translate(x px, y px) scale(z)` about the middle of the stage, so x and y are offsets from the middle.
// px/py below are a pointer's offset from the middle of the stage (clientX - stage centre).
export const MIN = 1, MAX = 8, STEP = 1.25, DOUBLE = 2.5;

const clamp = (z) => Math.min(MAX, Math.max(MIN, z));
export const reset = () => ({ z: 1, x: 0, y: 0 });

/** Zoom to `nz` keeping the image point under (px, py) where it is. Back at 1x the image is centred again. */
export function zoomAt(v, nz, px, py) {
  const z = clamp(nz); if (z <= MIN) return reset();
  const k = z / v.z;
  return { z, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}
/** The + and - buttons: one step in or out about the middle. */
export const step = (v, dir) => zoomAt(v, dir > 0 ? v.z * STEP : v.z / STEP, 0, 0);
/** Double click or double tap: fit <-> 2.5x on the clicked point. */
export const toggle = (v, px, py) => (v.z > MIN ? reset() : zoomAt(v, DOUBLE, px, py));

/**
 * Drag by (dx, dy) pixels. Only a zoomed image moves, and never further than its edge reaching the stage's edge.
 * box: { iw, ih } the image as laid out at 1x, { sw, sh } the stage.
 */
export function pan(v, dx, dy, box) {
  if (v.z <= MIN) return v;
  const lim = (img, stage) => Math.max(0, (img * v.z - stage) / 2), mx = lim(box.iw, box.sw), my = lim(box.ih, box.sh);
  return { z: v.z, x: Math.min(mx, Math.max(-mx, v.x + dx)), y: Math.min(my, Math.max(-my, v.y + dy)) };
}
/** Two fingers: the zoom follows the ratio of their distance, about their midpoint (px, py). */
export function pinch(v, d0, d1, px, py) {
  if (!(d0 > 0) || !(d1 > 0)) return v;
  return zoomAt(v, v.z * (d1 / d0), px, py);
}
export const label = (v) => Math.round(v.z * 100) + "%";
