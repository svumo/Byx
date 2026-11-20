// The zoom and pan maths of the image lightbox (web/src/lib/zoom.js). Pure: the DOM part (web/src/ui/lightbox.js) only turns events into these calls.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, a + " is not " + b);

test("zoomAt keeps the point under the pointer where it was (wheel toward the pointer)", async () => {
  const Z = await lib("zoom.js");
  // px/py: the pointer's offset from the middle of the stage. The image point under it, in image space, is (p - view.x) / z
  let v = Z.reset(); const p = { x: 120, y: -40 };
  const before = { x: (p.x - v.x) / v.z, y: (p.y - v.y) / v.z };
  v = Z.zoomAt(v, 2.5, p.x, p.y);
  near(v.z, 2.5); near((p.x - v.x) / v.z, before.x); near((p.y - v.y) / v.z, before.y);
  const w = Z.zoomAt(v, 4, 10, 10); near((10 - w.x) / w.z, (10 - v.x) / v.z);
});

test("zoom is clamped to 1x..8x, and returning to 1x recentres the image", async () => {
  const Z = await lib("zoom.js");
  assert.equal(Z.MIN, 1); assert.equal(Z.MAX, 8);
  assert.equal(Z.zoomAt(Z.reset(), 99, 0, 0).z, 8); assert.equal(Z.zoomAt(Z.reset(), 0.1, 0, 0).z, 1);
  const big = Z.zoomAt(Z.reset(), 3, 200, 100), back = Z.zoomAt(big, 1, 5, 5);
  assert.deepEqual([back.z, back.x, back.y], [1, 0, 0]);
});

test("step() is what the + and - buttons do: a fixed factor about the middle, clamped", async () => {
  const Z = await lib("zoom.js");
  const a = Z.step(Z.reset(), +1); assert.ok(a.z > 1); assert.equal(a.x, 0); assert.equal(a.y, 0);
  assert.equal(Z.step(Z.reset(), -1).z, 1, "cannot go below 1x");
  let v = Z.reset(); for (let i = 0; i < 40; i++) v = Z.step(v, +1); assert.equal(v.z, 8);
});

test("double click toggles between fit and 2.5x on the clicked point", async () => {
  const Z = await lib("zoom.js");
  const a = Z.toggle(Z.reset(), 50, 20); near(a.z, 2.5); near((50 - a.x) / a.z, 50);
  assert.deepEqual(Z.toggle(a, 0, 0), Z.reset(), "a second double click goes back to fit");
});

test("panning only moves a zoomed image, and never lets it leave the stage", async () => {
  const Z = await lib("zoom.js");
  const box = { iw: 800, ih: 600, sw: 1000, sh: 700 };       // image as laid out at 1x, and the stage it sits in
  assert.deepEqual(Z.pan(Z.reset(), 300, 300, box), Z.reset(), "at 1x there is nothing to pan");
  let v = Z.zoomAt(Z.reset(), 2, 0, 0);                      // 1600 x 1200 on a 1000 x 700 stage: it may move 300 and 250 either way
  v = Z.pan(v, 10000, 10000, box); assert.deepEqual([v.x, v.y], [300, 250]);
  v = Z.pan(v, -10000, -10000, box); assert.deepEqual([v.x, v.y], [-300, -250]);
  const small = Z.zoomAt(Z.reset(), 1.1, 0, 0);               // 880 x 660: smaller than the stage, so no pan at all
  assert.deepEqual([Z.pan(small, 50, 50, box).x, Z.pan(small, 50, 50, box).y], [0, 0]);
});

test("pinch: the zoom follows the ratio of the finger distances, about the midpoint", async () => {
  const Z = await lib("zoom.js");
  const v = Z.pinch(Z.reset(), 100, 200, 30, 30); near(v.z, 2); near((30 - v.x) / v.z, 30);
  assert.equal(Z.pinch(Z.reset(), 0, 200, 0, 0).z, 1, "a zero start distance is ignored");
  assert.equal(Z.pinch(Z.reset(), 100, 5000, 0, 0).z, 8);
});

test("label: the percentage shown between the buttons", async () => {
  const Z = await lib("zoom.js");
  assert.equal(Z.label(Z.reset()), "100%"); assert.equal(Z.label({ z: 2.5, x: 0, y: 0 }), "250%"); assert.equal(Z.label({ z: 1.234, x: 0, y: 0 }), "123%");
});
