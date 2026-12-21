// A laggy sidebar drag with four split windows open (owner report 2026-11-30). Pinned here: a layout drag (the sidebar and details panel edges, the split view's
// dividers, the details panel's dividers) writes at most once a frame and saves once, when it ends; a terminal's refit waits until the drag ends; the layout
// widths are custom properties that do not inherit, so a width step does not restyle every element of every window; transcript rows out of view skip layout
// while a drag lasts. web/src/lib/frame.js, web/src/ui/resizer.js driven with pointer events in the mini DOM (test/helpers/mini-dom.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const rd = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// frames by hand: requestAnimationFrame queues, frame() runs what is queued
function frames() {
  let q = new Map(), n = 0;
  const prev = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame];
  globalThis.requestAnimationFrame = (f) => { q.set(++n, f); return n; };
  globalThis.cancelAnimationFrame = (id) => { q.delete(id); };
  return {
    frame() { const fs = [...q.values()]; q = new Map(); fs.forEach((f) => f(performance.now())); },
    queued: () => q.size,
    restore() { [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = prev; },
  };
}

test("perFrame: many pushes in a frame make one call with the last arguments; flush runs a waiting call at once; cancel drops it", async () => {
  const { perFrame } = await lib("lib/frame.js"); const F = frames();
  try {
    const calls = []; const p = perFrame((x) => calls.push(x));
    for (let i = 1; i <= 8; i++) p.push(i);
    assert.equal(calls.length, 0, "nothing before the frame"); assert.equal(F.queued(), 1, "one frame asked for");
    F.frame(); assert.deepEqual(calls, [8]);
    p.push(9); p.flush(); assert.deepEqual(calls, [8, 9]); F.frame(); assert.deepEqual(calls, [8, 9], "a flushed call does not run again");
    p.push(10); p.cancel(); F.frame(); assert.deepEqual(calls, [8, 9]);
  } finally { F.restore(); }
});

test("layoutDrag: after() runs at once with no drag; during one it waits, once per function, until the last drag ends", async () => {
  const { layoutDrag } = await lib("lib/frame.js");
  let n = 0; const fn = () => n++;
  layoutDrag.after(fn); assert.equal(n, 1);
  layoutDrag.begin(); layoutDrag.begin(); assert.equal(layoutDrag.active(), true);
  layoutDrag.after(fn); layoutDrag.after(fn); assert.equal(n, 1, "waits");
  layoutDrag.end(); assert.equal(n, 1, "another drag still on");
  layoutDrag.end(); assert.equal(n, 2, "once for both"); assert.equal(layoutDrag.active(), false);
  layoutDrag.end(); assert.equal(layoutDrag.active(), false, "an extra end does not go below zero");
});

test("the sidebar edge: 20 moves in a frame are one width write, the save happens once on release, a terminal refit waits for the release", async () => {
  const restore = dom.install(); const F = frames();
  try {
    const { createResizer } = await lib("ui/resizer.js"); const { layoutDrag } = await lib("lib/frame.js");
    const app = document.createElement("div"); const writes = []; app.style.setProperty = (k, v) => writes.push([k, v]);
    let width = 264; const saves = [];
    const rz = createResizer({ kind: "sidebar", app, getWidth: () => width, onCommit: (w) => { saves.push(w); width = w; } });
    const ev = (type, x) => rz.el.dispatchEvent(dom.makeEvent(type, { clientX: x, button: 0, pointerId: 1 }));
    ev("pointerdown", 100);
    assert.equal(app.classList.contains("app--resizing"), true); assert.equal(layoutDrag.active(), true);
    let refits = 0; layoutDrag.after(() => refits++);
    for (let i = 1; i <= 20; i++) ev("pointermove", 100 + i);
    assert.equal(writes.length, 0, "no write between frames");
    F.frame(); assert.deepEqual(writes, [["--sidebar-w", "284px"]], "one write, the last position");
    for (let i = 21; i <= 40; i++) ev("pointermove", 100 + i);
    F.frame(); assert.equal(writes.length, 2);
    ev("pointermove", 150); assert.equal(refits, 0, "no refit during the drag"); assert.equal(saves.length, 0, "no save during the drag");
    ev("pointerup", 150);
    assert.deepEqual(saves, [314], "saved once, at the last move (flushed on release)"); assert.equal(refits, 1, "one refit when it ends");
    assert.equal(layoutDrag.active(), false); assert.equal(app.classList.contains("app--resizing"), false);
    F.frame(); assert.equal(writes.length, 3, "nothing left queued after the release");
  } finally { F.restore(); restore(); }
});

// Owner report: on macOS the sidebar and panel handles stayed where they were after a drag (WebKit does not update `--x: inherit` of a non-inheriting
// registered property). The handles and the slide-over panel no longer count on inheriting the widths from .app.
test("both edge handles and the panel get the widths inline: a sidebar or panel drag writes them once a frame onto .app, each handle and the panel", async () => {
  const restore = dom.install(); const F = frames();
  try {
    const { createResizer } = await lib("ui/resizer.js");
    const app = document.createElement("div");
    const sb = createResizer({ kind: "sidebar", app, getWidth: () => 264, onCommit: () => {} });
    const pn = createResizer({ kind: "panel", app, getWidth: () => 340, onCommit: () => {} });
    const panel = document.createElement("div"); panel.className = "panel";
    app.append(sb.el, pn.el, panel);
    const writes = new Map();
    for (const el of [app, sb.el, pn.el, panel]) { writes.set(el, []); el.style.setProperty = (k, v) => writes.get(el).push([k, v]); }
    const drag = (rz, from, to) => {
      const ev = (type, x) => rz.el.dispatchEvent(dom.makeEvent(type, { clientX: x, button: 0, pointerId: 1 }));
      ev("pointerdown", from);
      for (let i = 1; i <= 20; i++) ev("pointermove", from + (to - from) * i / 20);
      F.frame(); ev("pointerup", to);
    };
    drag(sb, 260, 340);
    for (const [el, w] of writes) assert.deepEqual(w, [["--sidebar-w", "344px"]], el.className || "app");
    for (const w of writes.values()) w.length = 0;
    drag(pn, 900, 820);
    for (const [el, w] of writes) assert.deepEqual(w, [["--panel-w", "420px"]], el.className || "app");
  } finally { F.restore(); restore(); }
});

test("the split dividers, the details panel dividers and the terminal refit go through lib/frame.js", () => {
  const mux = rd("web/src/ui/mux.js"), panel = rd("web/src/ui/panel.js"), raw = rd("web/src/ui/termRaw.js");
  assert.match(mux, /const step = perFrame\(/); assert.match(mux, /const up = \(\) => \{ step\.flush\(\);[^\n]*layoutDrag\.end\(\); \};/); assert.match(mux, /layoutDrag\.begin\(\)/);
  assert.match(panel, /const step = perFrame\(/); assert.match(panel, /step\.flush\(\); layoutDrag\.end\(\);/); assert.match(panel, /layoutDrag\.begin\(\)/);
  assert.match(raw, /new ResizeObserver\(\(\) => onSize\.push\(\)\)/); assert.match(raw, /perFrame\(\(\) => layoutDrag\.after\(\(\) => resync\(false\)\)\)/);
  assert.doesNotMatch(raw, /new ResizeObserver\(refit\)/, "no refit on every size step");
});

test("CSS: the layout widths do not inherit, the panel keeps the inherit as a fallback and the handles get their own; transcript rows skip layout out of view during a drag", () => {
  const shell = rd("web/src/shell.css"), chat = rd("web/src/chat.css");
  for (const v of ["--sidebar-w", "--panel-w", "--panel-eff"]) assert.match(shell, new RegExp("@property " + v + " \\{[^}]*inherits: false"), v);
  assert.match(shell, /^\.app > \.panel \{ --sidebar-w: inherit; --panel-w: inherit; --panel-eff: inherit; \}/m);
  assert.match(shell, /\.app > \.rz \{ --panel-eff: max\(280px, min\(var\(--panel-w\), calc\(100vw - var\(--sidebar-w\) - 380px\)\)\); \}/);
  assert.match(shell, /\.app--sb-off > \.rz \{ --panel-eff: max\(280px, min\(var\(--panel-w\), calc\(100vw - 380px\)\)\); \}/);
  assert.match(rd("web/src/app.js"), /setWidthVar\(app, "--sidebar-w", [^\n]*setWidthVar\(app, "--panel-w", /, "the saved layout reaches the handles too");
  assert.match(chat, /\.log > \* \{[^}]*contain-intrinsic-size: auto 80px/);
  assert.match(chat, /\.app--resizing \.log > \*, \.mux--resizing \.log > \* \{ content-visibility: auto; \}/);
});
