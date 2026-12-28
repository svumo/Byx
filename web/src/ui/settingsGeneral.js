// Settings › General (spec 6.9, concept #prefs setSec=general): Theme (Light / Dark / System), Accent colour (the seven presets of lib/accent.js and Custom),
// on Byx Desktop the window rows (ui/desktopApp.js), and "Terminals at once" read-only when the engine reports a cap (build choice).
// Theme and accent are saved on the server for the login (app.js), so a phone and a desktop match.
import { h } from "../lib/dom.js";
import { PRESETS, tok, presetName, isHex } from "../lib/accent.js";
import { segmented, switchEl, tag } from "../components.js";
import { THEMES, LABELS } from "../lib/theme.js";
import { hasShell } from "../lib/shell.js";
import { createDesktopApp } from "./desktopApp.js";

/** The theme the page is drawn in now (the swatches show the accent as this theme draws it). */
/** The theme choices in the concept's order (Light, Dark, System); lib/theme.js THEMES keeps dark first as the stored default. */
const THEME_ORDER = ["light", "dark", "system"].filter((v) => THEMES.includes(v));
const drawnTheme = () => (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");

/**
 * The accent swatches: one round button per preset (role radio), then Custom: a colour well (input type=color) that is "on" when the saved accent is no preset.
 * cur: the saved accent; mode: "light" | "dark"; onPick(hex).
 */
export function accentSwatches(cur, mode, onPick) {
  const custom = presetName(cur) === "Custom";
  const box = h("div", { class: "swatches", role: "radiogroup", "aria-label": "Accent colour" });
  for (const p of PRESETS) {
    const on = p.hex.toLowerCase() === String(cur).toLowerCase();
    box.append(h("button", { type: "button", class: "swatch" + (on ? " on" : ""), role: "radio", "aria-checked": String(on), "aria-label": p.name, title: p.name, dataset: { hex: p.hex }, onClick: () => onPick(p.hex) },
      h("span", { class: "sw", style: { background: tok(p.hex, mode).acc } })));
  }
  const well = h("input", { type: "color", class: "swatch-in", "aria-label": "Custom accent colour", title: "Custom colour" });
  well.value = isHex(cur) ? cur.toLowerCase() : PRESETS[0].hex;
  well.addEventListener("change", () => { if (isHex(well.value)) onPick(well.value.toLowerCase()); });
  box.append(h("label", { class: "swatch swatch--custom" + (custom ? " on" : ""), role: "radio", "aria-checked": String(custom), title: "Custom colour" },
    h("span", { class: "sw", style: { background: custom ? tok(cur, mode).acc : null } }), well, h("span", { class: "swatch-l" }, "Custom")));
  return box;
}

/** The accent row's second line: what the accent is for, and for a Custom colour the value used when it had to be darkened so text on it stays readable. */
export function accentNote(cur, mode) {
  const base = "Buttons, selection and links.";
  if (presetName(cur) !== "Custom") return base;
  const t = tok(cur, mode);
  return "Custom " + String(cur).toLowerCase() + (t.acc.toLowerCase() !== String(cur).toLowerCase() ? ", drawn as " + t.acc + " so text on it stays readable." : ".");
}

/** getAccent(), onAccent(hex), getTheme(), onTheme(t), getLearning(), onLearning(on) (null: no Learning row). desktop: build the Byx Desktop rows (default: when the shell is there). */
export function createGeneral({ getAccent, onAccent, getTheme = () => "dark", onTheme = () => {}, getLearning = () => false, onLearning = null, desktop = hasShell() }) {
  const el = h("div", { class: "grp" });
  const app = desktop ? createDesktopApp() : null;
  const themeRow = h("div", { class: "li" }), accentRow = h("div", { class: "li li--wrap" }), capRow = h("div", { class: "li" }), learnRow = h("div", { class: "li" });
  const list = h("div", { class: "card list" }, themeRow, accentRow, ...(onLearning ? [learnRow] : []), ...(app ? app.rows : []));
  el.append(h("h3", null, "General"), h("p", { class: "d" }, "Theme and accent are saved for your login, so your phone and desktop match."), list);
  let termMax = 0;
  function draw() {
    const mode = drawnTheme(), cur = getAccent();
    themeRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, "Theme"), h("small", null, "Follows your system unless you pick one.")),
      segmented({ label: "Theme", options: THEME_ORDER.map((v) => ({ value: v, label: LABELS[v] })), value: getTheme(), onChange: (v) => onTheme(v) }));
    accentRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, "Accent colour"), h("small", null, accentNote(cur, mode))),
      accentSwatches(cur, mode, (hex) => { onAccent(hex); draw(); }));
    if (onLearning) learnRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, "Learning"), h("small", null, "Chats say in plain sentences what each step does.")),
      switchEl({ checked: getLearning(), label: "Learning", onChange: (v) => onLearning(v) }));
    if (termMax > 0) {
      capRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, "Terminals at once"), h("small", null, "A new chat closes the one idle longest when all are taken.")), tag(String(termMax), { title: "Set on the engine (BYX_MAX_TERMINALS)" }));
      if (capRow.parentNode !== list) list.append(capRow);
    } else if (capRow.parentNode === list) capRow.remove();
  }
  return {
    el,
    /** st: the app state (termMax: the engine's terminal cap, 0 = none reported). */
    update(st) { termMax = (st && st.termMax) || 0; draw(); },
    refresh() { if (app) app.refresh(); },
  };
}
