// Destinations that are not built yet get an honest placeholder, and Settings has the accent colour picker.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { PRESETS, tok, DEFAULT_ACCENT } from "../lib/accent.js";
import { createNotifyControl } from "./notifyControl.js";

const COMING = {
  workflows: ["Workflows", "flow", "Project workflows, runs, schedules and the approval inbox."],
  fleet: ["Fleet", "server", "Agents by project, terminals, browsers and servers."],
  library: ["Library", "book", "Skills, workflows, prompts and memory, with where each one applies."],
  security: ["Security", "shield", "The Needs you queue, audit log and panic switch."],
};

const topbar = (title) => h("header", { class: "chat-head" },
  h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
  h("div", { class: "chat-title" }, h("b", null, title)));

export function createPlaceholder() {
  const body = h("div", { class: "page-body" });
  const head = h("div");
  const el = h("section", { class: "page" }, head, body);
  return {
    el,
    update(st) {
      const [title, ic, text] = COMING[st.route.dest] || ["", "chat", ""];
      head.replaceChildren(topbar(title));
      body.replaceChildren(h("div", { class: "soon" }, h("span", { class: "soon-i" }, icon(ic, 28)), h("h1", null, title), h("p", null, text), h("p", { class: "soon-s" }, "Not built yet.")));
    },
  };
}

export function createSettings({ getAccent, onAccent }) {
  const body = h("div", { class: "page-body settings" });
  const head = h("div", null, topbar("Settings"));
  const el = h("section", { class: "page" }, head, body);
  function draw() {
    const cur = getAccent(), t = tok(cur);
    body.replaceChildren(
      h("h2", { class: "set-h" }, "Appearance"),
      h("p", { class: "set-p" }, "The accent colour is used for buttons, selection and links. Status colours never change: running is always green, idle grey, needs you amber, failed red."),
      h("div", { class: "swatches", role: "radiogroup", "aria-label": "Accent colour" },
        ...PRESETS.map((p) => { const on = p.hex.toLowerCase() === cur.toLowerCase(); return h("button", { type: "button", class: "swatch" + (on ? " on" : ""), role: "radio", "aria-checked": String(on), title: p.name, onClick: () => { onAccent(p.hex); draw(); } }, h("span", { class: "sw", style: { background: tok(p.hex).acc } }), h("span", null, p.name)); })),
      h("div", { class: "set-read mono" }, "Using " + t.acc + " · white text contrast " + t.contrast + ":1" + (t.acc.toLowerCase() !== cur.toLowerCase() ? " (darkened from " + cur + " so text stays readable)" : "")),
      h("div", { class: "set-prev" }, h("button", { class: "btn btn--primary", type: "button" }, "Primary action"), h("span", { class: "pill pill--running" }, h("span", { class: "dot dot--running" }), "Running"), h("span", { class: "pill pill--idle" }, h("span", { class: "dot dot--idle" }), "Idle"),
        h("span", { class: "pill", style: { background: "var(--bg3)", color: "var(--warn)" } }, h("span", { class: "dot dot--needs" }), "Needs you"), h("span", { class: "pill", style: { background: "var(--bg3)", color: "var(--err)" } }, h("span", { class: "dot dot--failed" }), "Failed")),
      h("div", null, h("button", { class: "btn btn--ghost", type: "button", onClick: () => { onAccent(DEFAULT_ACCENT); draw(); } }, "Reset to violet")),
      h("p", { class: "set-p set-note" }, "Saved on the server for your login, so your phone and desktop match. This browser keeps a copy so the page paints in your colour before the server answers."));
  }
  const notify = createNotifyControl(); let last = 0;   // notifications live under the appearance section; checked at most every 4 s
  return { el, update() { draw(); body.append(notify.el); if (Date.now() - last > 4000) { last = Date.now(); notify.refresh(true); } } };
}
