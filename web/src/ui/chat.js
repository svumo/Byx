// The message log of one chat. Handles the same /ws events as the current console (snapshot, msg, delta, tool_start,
// tool, notify, error) and renders them with the same rules: assistant text as markdown, tool calls folded into a
// "N steps" group, output under each step. Everything is built with DOM nodes, never innerHTML.
import { h } from "../lib/dom.js";
import { renderMarkdown } from "../lib/markdown.js";

const argLabel = (a) => {
  if (a == null) return "";
  if (typeof a === "string") return a.slice(0, 70);
  const s = a.command || a.path || a.file_path || a.pattern || a.query || a.url || (Object.keys(a).length ? JSON.stringify(a) : "");
  return String(s).slice(0, 70);
};

export function createChatLog({ onThink } = {}) {
  const el = h("div", { class: "log", role: "log", "aria-live": "polite" });
  const steps = new Map();
  let live = null;

  const near = () => el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  const keepBottom = (was) => { if (was) el.scrollTop = el.scrollHeight; };
  const row = (kind) => { const b = h("div", { class: "bub" }), r = h("div", { class: "row " + kind }, b); el.append(r); return { row: r, b }; };

  function toolGroup() {
    let g = el.lastElementChild;
    if (!(g && g.classList.contains("tools"))) { g = h("details", { class: "tools" }, h("summary")); g.n = 0; el.append(g); }
    return g;
  }
  function toolStep(callId, name, args) {
    if (callId && steps.has(callId)) return steps.get(callId);
    const g = toolGroup(); g.n++; g.firstChild.textContent = g.n + " step" + (g.n > 1 ? "s" : "");
    const d = h("details", { class: "tstep" }), lab = argLabel(args);
    d.append(h("summary", null, h("span", { class: "lbl" }, name), lab ? " · " + lab : ""));
    if (args != null && (typeof args === "string" || Object.keys(args).length)) {
      d.append(h("details", { class: "tio" }, h("summary", null, "Input"), h("pre", null, h("code", null, typeof args === "string" ? args : JSON.stringify(args, null, 2)))));
    }
    g.append(d); if (callId) steps.set(callId, d);
    return d;
  }
  function toolOut(step, text, bad, ms) {
    if (!step || step.done) return;
    step.done = true;
    const dur = ms != null ? (ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : ms + "ms") : null;
    step.append(h("details", { class: "tio" + (bad ? " bad" : "") }, h("summary", null, "Output" + (dur ? " · " + dur : "") + (bad ? " · failed" : "")),
      h("pre", null, h("code", null, text && text.trim() ? text : bad ? "(failed)" : "(no output)"))));
    if (bad) step.classList.add("bad");
  }
  function note(kind, text) { el.append(h("div", { class: "note " + kind }, text)); }

  function add(m) {
    if (m.role === "user") {
      const x = row("u");
      if (typeof m.content === "string") x.b.textContent = m.content;
      else for (const b of m.content || []) {
        if (b.type === "image" && b.data) x.b.append(h("img", { src: "data:" + (b.mimeType || "image/jpeg") + ";base64," + b.data, alt: "attached image" }));
        else if (b.text) x.b.append(document.createTextNode(b.text));
      }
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
  function delta(t) {
    if (!live) { live = row("a"); live.raw = ""; }
    live.raw += t; renderMarkdown(h, live.b, live.raw);
  }

  // Small chip in the transcript for "attached skill X" / "detached memory Y": queued until the agent next pauses, then "told".
  const chips = new Map();
  function attachNote(m) {
    const key = String(m.at || m.text);
    let c = chips.get(key);
    if (m.cancelled) { if (c) { c.remove(); chips.delete(key); } return; }
    if (!c) { c = h("div", { class: "achip" }); chips.set(key, c); el.append(c); }
    c.className = "achip" + (m.pending ? " pending" : "");
    c.replaceChildren(h("span", { class: "dot", style: { background: m.pending ? "var(--warn)" : "var(--skill)" } }), String(m.text || "Attachments changed"), h("span", { class: "achip-s" }, m.pending ? "queued until the next pause" : m.delivered ? "agent told" : ""));
  }

  return {
    el, attachNote,
    reset() { el.textContent = ""; steps.clear(); chips.clear(); live = null; },
    /** Returns true when it consumed the message. */
    handle(m) {
      const was = near();
      switch (m.type) {
        case "snapshot": this.reset(); (m.messages || []).forEach(add); if (m.streaming) delta(m.streaming); el.scrollTop = el.scrollHeight; return true;
        case "msg": if (m.message.role === "assistant" && live) { live.row.remove(); live = null; } add(m.message); break;
        case "delta": delta(m.delta); break;
        case "think": if (onThink) onThink(m.delta); return true;
        case "tool_start": toolStep(m.callId, m.name, m.args); break;
        case "tool": { let st = m.callId ? steps.get(m.callId) : null; if (!st) st = toolStep(m.callId, m.name, null); toolOut(st, m.output || "", !!m.isError, m.durationMs); break; }
        case "notify": note(m.level === "error" ? "err" : "", m.message); break;
        case "error": note("err", m.error); break;
        default: return false;
      }
      keepBottom(was); return true;
    },
    note(kind, text) { const was = near(); note(kind, text); keepBottom(was); },
  };
}
