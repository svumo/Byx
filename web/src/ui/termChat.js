// The transcript of a Claude terminal: the normalised stream (user and assistant messages, tool calls folded into groups,
// thinking, turn ends) drawn row by row. Each row has a stable key, so an update to one tool call
// rebuilds that row only and keeps the scroll position and whatever the person had expanded.
// Everything is built with DOM nodes, never innerHTML.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { renderMarkdown } from "../lib/markdown.js";
import { toolsSummary, toolsActivity, isQuietStep, decisionLabel, hhmm, askView, sameEntry } from "../lib/termData.js";
import { lightboxClick } from "./lightbox.js";
import { mediaSrc } from "../lib/transport.js";
import { diffLines } from "../lib/diff.js";

const DIFF_MAX = 60;      // lines shown in a step's diff box; the rest is one "N more lines" line (the Input below has all of it)
/**
 * The diff box of an edit step (spec 6.3), pure: Edit (old_string -> new_string), MultiEdit (each edit) and Write (the new file, all added).
 * -> { file, lines: [{ t: " " | "-" | "+", s }], more } or null for any other tool or an input without the strings.
 */
export function stepDiff(name, input) {
  const i = input && typeof input === "object" ? input : null;
  if (!i) return null;
  const file = String(i.file_path || i.path || i.notebook_path || "");
  let lines = null;
  if (name === "Edit" && typeof i.old_string === "string" && typeof i.new_string === "string") lines = diffLines(i.old_string, i.new_string);
  else if (name === "MultiEdit" && Array.isArray(i.edits)) lines = i.edits.filter((e) => e && typeof e.old_string === "string" && typeof e.new_string === "string").flatMap((e) => diffLines(e.old_string, e.new_string));
  else if (name === "Write" && typeof i.content === "string") lines = diffLines("", i.content);
  if (!lines || !lines.length) return null;
  const changed = lines.filter((l) => l.t !== " ");
  if (!changed.length) return null;
  const shown = lines.length > DIFF_MAX ? changed.slice(0, DIFF_MAX) : lines;      // a long change shows only its changed lines
  return { file, lines: shown, more: Math.max(0, (lines.length > DIFF_MAX ? changed.length : lines.length) - shown.length) };
}
const DIFF_CLS = { "+": "tdiff-a", "-": "tdiff-d", " ": "tdiff-c" };
function diffEl(d) {
  return h("div", { class: "tdiff", role: "group", "aria-label": "Changes" + (d.file ? " to " + d.file : "") },
    d.file ? h("div", { class: "tdiff-h" }, d.file) : null,
    ...d.lines.map((l) => h("div", { class: DIFF_CLS[l.t] || "tdiff-c" }, l.t + l.s)),
    d.more ? h("div", { class: "tdiff-m" }, d.more + " more line" + (d.more > 1 ? "s" : "")) : null);
}

const dur = (ms) => (ms >= 3600000 ? Math.floor(ms / 3600000) + "h " + Math.floor((ms % 3600000) / 60000) + "m" : ms >= 60000 ? Math.floor(ms / 60000) + "m " + String(Math.round((ms % 60000) / 1000)).padStart(2, "0") + "s" : (ms / 1000).toFixed(ms >= 10000 ? 0 : 1) + "s");
const glyph = (s) => (s.status === "error" ? "x" : s.status === "running" ? "…" : "✓");

function stepEl(s, wasOpen) {
  const dec = s.result && s.result.decision !== "once" ? decisionLabel(s.result.decision) : "";      // "allowed once" on every row was noise: only a denial or a session-wide allow is worth a tag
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
  const diff = stepDiff(s.name, s.input);
  if (diff) d.append(diffEl(diff));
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

// One picture as a thumbnail that opens full size: by its file name on the Server (GET /api/v2/term-images/<name>), a data: URL fetched with the auth header in
// Byx Desktop (lib/transport.js). A pasted picture and a picture a tool returned are drawn the same way.
function thumbEl(media, name, alt) {
  const img = h("img", { alt, loading: "lazy" }); media("/api/v2/term-images/" + encodeURIComponent(name), (u) => { img.src = u; });
  return h("button", { type: "button", class: "pvo tthumb", "aria-label": "View " + alt + " full size", onClick: (e) => { const u = img.getAttribute("src"); if (u) lightboxClick(u, alt)(e); } }, img);
}

function build(e, old, media = mediaSrc) {
  switch (e.kind) {
    case "user": {
      const names = e.imageNames || [], other = (e.images || 0) - names.length;          // images whose file is ours show as thumbnails; the rest (pasted into the terminal) only as a count
      return h("div", { class: "row u" + (e.pending ? " pending" : "") }, h("div", { class: "bub" },
        names.length ? h("div", { class: "tthumbs" }, ...names.map((n, i) => thumbEl(media, n, "attached image " + (i + 1)))) : null,
        e.fileNames && e.fileNames.length ? h("div", { class: "tfiles", role: "list", "aria-label": "Attached files" }, ...e.fileNames.map((n) => h("span", { class: "tfile", role: "listitem", title: n }, icon("file", 12), h("span", { class: "tfile-n" }, n)))) : null,
        e.text,
        other > 0 ? h("div", { class: "timg" }, other + (other > 1 ? " images" : " image") + " attached") : null,
        e.fileCount ? h("div", { class: "timg" }, e.fileCount + (e.fileCount > 1 ? " files" : " file") + " attached") : null,
        e.pending ? h("div", { class: "bub-state", role: "status" }, "sending…") : null));      // the first message of a new chat, not in the transcript yet (lib/termData.js withPendingFirst)
    }
    case "text": { const b = h("div", { class: "bub" }); renderMarkdown(h, b, e.text); return h("div", { class: "row a" }, b); }
    case "thinking": {
      const first = e.text.trim().split("\n")[0].replace(/[*_#`>]/g, "").trim();
      return h("details", { class: "tthink" }, h("summary", null, h("span", { class: "tthink-l" }, "Thought"), h("span", { class: "tthink-p" }, first.length > 110 ? first.slice(0, 109) + "…" : first)), h("div", { class: "tthink-b" }, e.text));
    }
    case "tools": {
      const sm = toolsSummary(e.steps), shown = e.steps.filter((s) => !isQuietStep(s)), cur = sm.running ? [...e.steps].reverse().find((s) => s.status === "running" && !isQuietStep(s)) : null;
      const openIds = new Set(old ? [...old.querySelectorAll("details.tstep[open]")].map((x) => x.dataset.id) : []);
      const state = sm.running ? "running" : sm.failed ? "failed" : "done";
      const g = h("details", { class: "tools tools--" + state },
        h("summary", null,
          h("span", { class: "tdot tdot--" + state, "aria-hidden": "true" }),
          h("b", { class: "tcnt" }, (shown.length || e.steps.length) + ((shown.length || e.steps.length) === 1 ? " step" : " steps")),
          h("span", { class: "tnames" }, toolsActivity(e.steps)),
          cur && cur.label ? h("span", { class: "tnow" }, cur.label) : null,
          sm.failed ? h("span", { class: "tbad" }, sm.failed + " failed") : null,
          e.side ? h("span", { class: "tcount", title: e.side + " subagent message" + (e.side > 1 ? "s" : "") + " hidden" }, "+" + e.side + " subagent") : null));
      const list = h("div", { class: "tsteps" });
      for (const s of shown) list.append(stepEl(s, openIds.has(s.id)));
      if (!shown.length) list.append(h("div", { class: "tpend" }, "Only waiting steps (Poll)"));
      g.append(list);
      g.open = old ? old.open : false;      // closed by default: a failed group shows it in its title; open one to see each step
      return g;
    }
    case "event": return h("div", { class: "tevent tevent--" + e.tone, role: "note" },
      h("span", { class: "tevent-pill" }, h("span", { class: "tevent-i", "aria-hidden": "true" }, e.tone === "stop" ? "■" : "›"), h("b", null, e.label), e.sub && e.tone !== "stop" ? h("span", { class: "tevent-s" }, e.sub) : null, e.at ? h("span", { class: "tevent-t" }, hhmm(e.at)) : null));
    case "turn": return h("div", { class: "tturn" }, h("span", null, dur(e.ms)));
    case "compact": return h("details", { class: "tcompact" }, h("summary", null, "Conversation compacted" + (e.at ? " · " + hhmm(e.at) : "")), e.text ? h("div", { class: "tthink-b" }, e.text) : null);
    case "shots": {      // the pictures a tool returned, under its call (termData.js buildTimeline)
      const who = (e.tool || "tool").replace(/^mcp__[^_]+__/, "");
      return h("div", { class: "tshots", role: "group", "aria-label": "Pictures from " + who }, h("div", { class: "tthumbs" }, ...e.names.map((n, i) => thumbEl(media, n, who + " picture " + (i + 1)))),
        e.left > 0 ? h("div", { class: "timg" }, e.left + (e.left > 1 ? " more pictures" : " more picture") + " not shown") : null);
    }
    case "note": return h("div", { class: "note" + (e.bad ? " err" : "") }, e.text);
    default: return h("div");
  }
}

/** opts.media: how a picture is fetched (lib/net.js mediaSrc: this computer's engine, or a Linked Server for a chat there). */
export function createTermLog({ media = mediaSrc } = {}) {
  const el = h("div", { class: "log tlog", role: "log", "aria-label": "Transcript", "aria-live": "polite" });
  const rows = new Map();
  let tail = null, pinned = true;
  el.addEventListener("scroll", () => { pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 160; }, { passive: true });

  return {
    el,
    /** entries: from buildTimeline. tailEl: node kept last (the "Running on ..." line) or null. */
    sync(entries, tailEl) {
      const stick = pinned; const keep = new Set(); let prev = null, dirty = false;
      for (const e of entries) {
        keep.add(e.key);
        let r = rows.get(e.key);
        if (!r || !sameEntry(r.e, e)) {                    // by identity of the stream objects: no JSON of every tool output on every update
          const n = build(e, r && r.el, media);
          if (r && r.el.parentNode) r.el.replaceWith(n);
          r = { e, el: n }; rows.set(e.key, r); dirty = true;
        } else r.e = e;
        const want = prev ? prev.nextSibling : el.firstChild;
        if (r.el !== want) { el.insertBefore(r.el, want); dirty = true; }
        prev = r.el;
      }
      for (const [k, r] of rows) if (!keep.has(k)) { r.el.remove(); rows.delete(k); dirty = true; }
      if (tail && tail !== tailEl) { tail.remove(); dirty = true; }
      tail = tailEl || null;
      if (tail && el.lastChild !== tail) { el.append(tail); dirty = true; }
      if (stick && dirty) el.scrollTop = el.scrollHeight;      // only when something changed: setting scrollTop forces a layout of the whole transcript
    },
    reset() { el.textContent = ""; rows.clear(); tail = null; pinned = true; },
    scrollEnd() { el.scrollTop = el.scrollHeight; pinned = true; },
  };
}

// The live line at the end of a running transcript: a pulsing green dot, a word that changes every few seconds (or what the running tool is doing),
// and how long the turn has run. One element, updated in place by its own timer, which stops when the line leaves the page.
const IDLE_WORDS = ["Thinking", "Working", "Pondering", "Tinkering", "Mulling it over", "Piecing it together", "Cooking", "Figuring it out"];
const TOOL_WORD = [[/^(Bash|REPL|PowerShell)$/, "Running a command"], [/^Read$/, "Reading"], [/^(Edit|MultiEdit|Write|NotebookEdit)$/, "Editing"], [/^(Grep|Glob|LSP)$/, "Searching the code"],
  [/^(WebFetch|WebSearch)$/, "Searching the web"], [/^(Agent|Task)$/, "Running an agent"], [/browser/, "Using the browser"]];
export function createRunTail() {
  const word = h("span", { class: "trun-w" }), time = h("span", { class: "trun-t" });
  const el = h("div", { class: "trun", role: "status", "aria-live": "off" }, h("span", { class: "trun-dot", "aria-hidden": "true" }), word, time);
  let since = 0, tool = "", i = Math.floor(Math.random() * IDLE_WORDS.length), shownAt = 0, timer = 0;
  const pick = () => { const t = tool && TOOL_WORD.find(([re]) => re.test(tool)); return t ? t[1] : IDLE_WORDS[i % IDLE_WORDS.length]; };
  function tick() {
    if (!el.isConnected) { clearInterval(timer); timer = 0; return; }
    const now = Date.now();
    if (now - shownAt > 3200) { i++; shownAt = now; const w = pick() + "…"; if (word.textContent !== w) { word.classList.remove("in"); void word.offsetWidth; word.textContent = w; word.classList.add("in"); } }
    time.textContent = since ? dur(Math.max(0, now - since)).replace(/\.\ds$/, "s") : "";
  }
  return {
    el,
    /** since: when the turn began (ms); toolName: the running tool, if any (plumbing like Poll counts as thinking). */
    set({ since: s, toolName }) {
      since = s || 0; const t = toolName && !/^(Poll|ToolSearch)$/.test(toolName) ? toolName : "";
      if (t !== tool) { tool = t; shownAt = 0; }
      if (!timer) timer = setInterval(tick, 1000);
      tick();
    },
  };
}
