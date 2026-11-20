// The transcript of a Claude terminal: the normalised stream (user and assistant messages, tool calls folded into groups,
// thinking, turn ends, account-swap dividers) drawn row by row. Each row has a stable key, so an update to one tool call
// rebuilds that row only and keeps the scroll position and whatever the person had expanded.
// Everything is built with DOM nodes, never innerHTML.
import { h } from "../lib/dom.js";
import { renderMarkdown } from "../lib/markdown.js";
import { accountColor } from "../lib/group.js";
import { toolsSummary, decisionLabel, hhmm, askView } from "../lib/termData.js";
import { lightboxClick } from "./lightbox.js";

const dur = (ms) => (ms >= 60000 ? Math.floor(ms / 60000) + "m " + String(Math.round((ms % 60000) / 1000)).padStart(2, "0") + "s" : (ms / 1000).toFixed(ms >= 10000 ? 0 : 1) + "s");
const glyph = (s) => (s.status === "error" ? "x" : s.status === "running" ? "…" : "✓");

function stepEl(s, wasOpen) {
  const dec = decisionLabel(s.result && s.result.decision);
  const d = h("details", { class: "tstep" + (s.status === "error" ? " bad" : ""), dataset: { id: s.id } },
    h("summary", null,
      h("span", { class: "tglyph tglyph--" + (s.status || "running"), "aria-hidden": "true" }, glyph(s)), h("span", { class: "lbl" }, s.name || "tool"), s.label ? h("span", { class: "tlab" }, s.label) : null,
      dec ? h("span", { class: "tdec" + (s.result.decision === "denied" ? " tdec--no" : "") }, dec) : null));
  const ask = s.name === "AskUserQuestion" ? askView(s) : null;       // Claude's own questions and plan read as text, the raw input stays one click away
  if (ask) d.append(h("div", { class: "task" }, ...ask.map((q) => h("div", { class: "task-q" },
    h("div", { class: "task-t" }, q.header ? h("span", { class: "qf-chip" }, q.header) : null, q.question),
    h("div", { class: "task-o" }, ...q.options.map((o) => h("span", { class: "task-opt" + (q.answer != null && q.answer.toLowerCase().includes(o.toLowerCase()) ? " on" : "") }, o))),
    q.answer != null ? h("div", { class: "task-a" }, "→ ", h("b", null, q.answer)) : h("div", { class: "tpend" }, "Waiting for your answer")))));
  if (s.name === "ExitPlanMode" && s.input && typeof s.input.plan === "string" && s.input.plan.trim()) d.append(h("details", { class: "tio", open: "" }, h("summary", null, "Plan"), h("pre", { class: "tplan" }, h("code", null, s.input.plan))));
  const hasInput = s.input && typeof s.input === "object" && Object.keys(s.input).length;
  if (hasInput) d.append(h("details", { class: "tio" }, h("summary", null, "Input" + (s.truncated ? " (shortened)" : "")), h("pre", null, h("code", null, JSON.stringify(s.input, null, 2)))));
  if (s.result) {
    const bad = !!s.result.isError;
    d.append(h("details", { class: "tio" + (bad ? " bad" : "") }, h("summary", null, "Output" + (bad ? " · failed" : "") + (s.result.truncated ? " (shortened)" : "")),
      h("pre", null, h("code", null, s.result.text && s.result.text.trim() ? s.result.text : bad ? "(failed)" : "(no output)"))));
  } else if (s.status === "running") d.append(h("div", { class: "tpend" }, "Waiting for the result"));
  if (wasOpen) d.open = true;
  return d;
}

function build(e, old) {
  switch (e.kind) {
    case "user": {
      const names = e.imageNames || [], other = (e.images || 0) - names.length;          // images whose file is ours show as thumbnails; the rest (pasted into the terminal) only as a count
      return h("div", { class: "row u" }, h("div", { class: "bub" },
        names.length ? h("div", { class: "tthumbs" }, ...names.map((n, i) => { const src = "/api/v2/term-images/" + encodeURIComponent(n), alt = "attached image " + (i + 1); return h("button", { type: "button", class: "pvo tthumb", "aria-label": "View " + alt + " full size", onClick: lightboxClick(src, alt) }, h("img", { src, alt, loading: "lazy" })); })) : null,
        e.text,
        other > 0 ? h("div", { class: "timg" }, other + (other > 1 ? " images" : " image") + " attached") : null));
    }
    case "text": { const b = h("div", { class: "bub" }); renderMarkdown(h, b, e.text); return h("div", { class: "row a" }, b); }
    case "thinking": return h("details", { class: "tthink" }, h("summary", null, e.redacted ? "Thinking (hidden)" : "Thinking"), e.text ? h("div", { class: "tthink-b" }, e.text) : null);
    case "tools": {
      const sm = toolsSummary(e.steps);
      const openIds = new Set(old ? [...old.querySelectorAll("details.tstep[open]")].map((x) => x.dataset.id) : []);
      const g = h("details", { class: "tools" + (sm.failed ? " tools--bad" : "") },
        h("summary", null, h("span", { class: "tdot tdot--" + (sm.running ? "running" : sm.failed ? "failed" : "done") }), h("span", { class: "tnames" }, sm.names), h("span", { class: "tcount" }, sm.n + (sm.n > 1 ? " steps" : " step") + (sm.running ? " · " + sm.running + " running" : "") + (sm.failed ? " · " + sm.failed + " failed" : "") + (e.side ? " · " + e.side + " subagent message" + (e.side > 1 ? "s" : "") + " hidden" : ""))));
      for (const s of e.steps) g.append(stepEl(s, openIds.has(s.id)));
      g.open = old ? old.open : sm.running > 0 || sm.failed > 0;
      return g;
    }
    case "turn": return h("div", { class: "tturn" }, h("span", null, "Turn took " + dur(e.ms)));
    case "compact": return h("details", { class: "tcompact" }, h("summary", null, "Conversation compacted" + (e.at ? " · " + hhmm(e.at) : "")), e.text ? h("div", { class: "tthink-b" }, e.text) : null);
    case "swap": return h("div", { class: "tswap" }, h("span", { class: "tswap-l" }),
      h("div", { class: "tswap-m" },
        h("span", { class: "tswap-pill" }, h("span", { class: "dot", style: { background: accountColor(e.from) } }), e.from || "default", h("span", { class: "tswap-arr" }, "›"), h("span", { class: "dot", style: { background: accountColor(e.to) } }), h("b", null, e.to), h("span", { class: "mono tswap-t" }, hhmm(e.at))),
        h("span", { class: "tswap-s" }, e.continuedIn ? "Continued in a new " + e.to + " chat · this one is kept as history" : e.continuedFrom ? "Continued from an earlier " + e.from + " chat · only a hand-off note carried over" : "Same terminal and session · the next reply comes from " + e.to)),
      h("span", { class: "tswap-l" }));
    case "note": return h("div", { class: "note" + (e.bad ? " err" : "") }, e.text);
    default: return h("div");
  }
}

export function createTermLog() {
  const el = h("div", { class: "log tlog", role: "log", "aria-label": "Transcript", "aria-live": "polite" });
  const rows = new Map();
  let tail = null, pinned = true;
  el.addEventListener("scroll", () => { pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 160; }, { passive: true });

  return {
    el,
    /** entries: from buildTimeline. tailEl: node kept last (the "Running on ..." line) or null. */
    sync(entries, tailEl) {
      const stick = pinned; const keep = new Set(); let prev = null;
      for (const e of entries) {
        keep.add(e.key);
        const sig = JSON.stringify(e); let r = rows.get(e.key);
        if (!r || r.sig !== sig) {
          const n = build(e, r && r.el);
          if (r && r.el.parentNode) r.el.replaceWith(n);
          r = { sig, el: n }; rows.set(e.key, r);
        }
        const want = prev ? prev.nextSibling : el.firstChild;
        if (r.el !== want) el.insertBefore(r.el, want);
        prev = r.el;
      }
      for (const [k, r] of rows) if (!keep.has(k)) { r.el.remove(); rows.delete(k); }
      if (tail && tail !== tailEl) tail.remove();
      tail = tailEl || null;
      if (tail && el.lastChild !== tail) el.append(tail);
      if (stick) el.scrollTop = el.scrollHeight;
    },
    reset() { el.textContent = ""; rows.clear(); tail = null; pinned = true; },
    scrollEnd() { el.scrollTop = el.scrollHeight; pinned = true; },
  };
}
