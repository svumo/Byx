// Byx Desktop's own title bar: the window has no OS frame (desktop/src-tauri/src/main.rs, decorations off), so this bar is where it is dragged from
// and where its three buttons are: orange minimises, green maximises or restores, red closes the window (Byx and its chats stay in the tray).
// On the right (Windows) they read orange, green, red, left to right, so close is in the corner as on Windows; on the left (macOS style, Settings >
// General, lib/windowButtons.js) they take the macOS order: red, orange, green.
// Double-click the bar to maximise or restore. Only drawn inside Byx Desktop (lib/shell.js hasShell).
import { h, svgEl } from "../lib/dom.js";
import { mark, byxText } from "../lib/brand.js";
import { windowControl } from "../lib/shell.js";
import { buttonSide, onButtonSide } from "../lib/windowButtons.js";

const GLYPH = { close: '<path d="M2 2l6 6M8 2l-6 6"/>', min: '<path d="M1.5 5h7"/>', max: '<path d="M5 1.5v7M1.5 5h7"/>' };
const BUTTONS = { close: ["Close", "close"], min: ["Minimise", "minimize"], max: ["Maximise or restore", "toggle_maximize"] };

/** @param {{ control?: (action: string) => Promise<void> }} [deps] */
export function createTitleBar(deps = {}) {
  const control = deps.control || windowControl;
  const act = (/** @type {any} */ a) => { control(a).catch(() => {}); };
  const el = h("header", { class: "tb" });
  const dot = (/** @type {"close" | "min" | "max"} */ k) => {
    const [label, action] = BUTTONS[k];
    return h("button", { class: "tb-dot tb-dot--" + k, type: "button", title: label, "aria-label": label, onClick: (/** @type {Event} */ e) => { e.stopPropagation(); act(action); } },
      svgEl("tb-glyph", 10, "0 0 10 10", GLYPH[k]));
  };
  const brand = h("span", { class: "tb-brand" }, mark(16, { tight: true }), h("span", null, byxText("Byx")));
  function draw(/** @type {"left" | "right"} */ side) {
    const dots = h("div", { class: "tb-dots", role: "group", "aria-label": "Window" }, ...(side === "left" ? [dot("close"), dot("min"), dot("max")] : [dot("min"), dot("max"), dot("close")]));
    el.dataset.side = side;
    el.replaceChildren(...(side === "left" ? [dots, h("span", { class: "tb-sp" }), brand] : [brand, h("span", { class: "tb-sp" }), dots]));      // the logo takes the other end from the buttons
  }
  // Pressing on the bar (not on a button) drags the window; a double press maximises or restores it, as an OS title bar does.
  el.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest("button"))) return;
    e.preventDefault();
    act(e.detail === 2 ? "toggle_maximize" : "drag");
  });
  draw(buttonSide());
  const stop = onButtonSide(draw);
  return { el, draw, stop };
}
