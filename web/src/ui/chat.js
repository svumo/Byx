// The read-only message log for an earlier chat (ui/earlierChat.js). It draws the message list the server read from the old file
// (earlier-history.js: user text, assistant text, tool calls and their output): assistant text as markdown, tool calls folded into a
// "N steps" group with the output under each step. Everything is built with DOM nodes, never innerHTML. Nothing here is live: no stream, no composer.
import { h } from "../lib/dom.js";
import { renderMarkdown } from "../lib/markdown.js";
import { toolArgsView } from "../lib/earlierChats.js";
import { lightboxClick } from "./lightbox.js";

// imageSrc(block) -> a URL or "": a user picture block ({ type: "image", sha256 }) shown as a thumbnail (a synced record: ui/syncedChat.js); without it pictures are not drawn.
export function createChatLog({ imageSrc = () => "" } = {}) {
  const el = h("div", { class: "log", role: "log", "aria-label": "Earlier chat transcript" });
  const steps = new Map();

  const row = (kind) => { const b = h("div", { class: "bub" }), r = h("div", { class: "row " + kind }, b); el.append(r); return { row: r, b }; };

  function toolGroup() {
    let g = el.lastElementChild;
    if (!(g && g.classList.contains("tools"))) { g = h("details", { class: "tools" }, h("summary")); g.n = 0; el.append(g); }
    return g;
  }
  function toolStep(callId, name, args) {
    const g = toolGroup(); g.n++; g.firstChild.textContent = g.n + " step" + (g.n > 1 ? "s" : "");
    const d = h("details", { class: "tstep" }), { label, text } = toolArgsView(args);
    d.append(h("summary", null, h("span", { class: "lbl" }, name), label ? " · " + label : ""));
    if (text) d.append(h("details", { class: "tio" }, h("summary", null, "Input"), h("pre", null, h("code", null, text))));
    g.append(d); if (callId) steps.set(callId, d);
    return d;
  }
  function toolOut(step, text, bad) {
    if (!step || step.done) return;
    step.done = true;
    step.append(h("details", { class: "tio" + (bad ? " bad" : "") }, h("summary", null, "Output" + (bad ? " · failed" : "")),
      h("pre", null, h("code", null, text && text.trim() ? text : bad ? "(failed)" : "(no output)"))));
    if (bad) step.classList.add("bad");
  }

  function add(m) {
    if (m.role === "user") {
      const x = row("u"), blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content || [];
      const pics = blocks.map((b) => (b && b.type === "image" ? imageSrc(b) : "")).filter(Boolean), lost = blocks.filter((b) => b && b.type === "image").length - pics.length;
      if (pics.length) x.b.append(h("div", { class: "tthumbs" }, ...pics.map((src, i) => { const alt = "picture " + (i + 1); return h("button", { type: "button", class: "pvo tthumb", "aria-label": "View " + alt + " full size", onClick: lightboxClick(src, alt) }, h("img", { src, alt, loading: "lazy" })); })));
      x.b.append([...(lost > 0 ? ["[image]"] : []), ...blocks.filter((b) => b && b.type !== "image").map((b) => b.text || "")].join("\n"));
    } else if (m.role === "assistant") {
      for (const b of m.content || []) {
        if (b.type === "text" && b.text.trim()) renderMarkdown(h, row("a").b, b.text);
        else if (b.type === "toolCall") toolStep(b.id, b.name, b.arguments);
      }
    } else if (m.role === "toolResult") {
      const txt = (Array.isArray(m.content) ? m.content : []).map((b) => (b && b.text ? b.text : "")).join("\n");
      toolOut(steps.get(m.toolCallId), txt, !!m.isError);
    }
  }

  return {
    el,
    reset() { el.textContent = ""; steps.clear(); },
    /** Replaces everything with these messages and scrolls to the end. */
    show(messages) { this.reset(); (messages || []).forEach(add); el.scrollTop = el.scrollHeight; },
    note(kind, text) { el.append(h("div", { class: "note " + kind }, text)); },
  };
}
