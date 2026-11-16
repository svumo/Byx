// The @ menu in every composer: type "@" at the start of a word and a list of Projects, Skills, Workflows, Servers and Agents opens
// above the box. Arrow keys move, Enter or Tab inserts "@name", Esc closes. The lists are real: the store (projects, servers, terminals,
// chats), /api/v2/skills and wf_overview, refreshed when the menu opens. The inserted text is a plain "@name" in the message.
import { h } from "../lib/dom.js";
import { loadSkills, loadWorkflows, loadPrompts } from "../lib/data.js";
import { visibleWorkflows } from "../lib/wfData.js";
import { KINDS, EMPTY_TEXT, mentionAt, insertMention, insertPrompt, buildMentionItems, filterMentions } from "../lib/mentionData.js";

let source = null;                 // { ws, getState } set once by app.js
export const setMentionSource = (s) => { source = s; };

const cache = { t: 0, skills: [], workflows: [], prompts: [], loading: false, loaded: false };
let gen = 0;                                                  // bumped by dropPromptCache; a refresh that started before it must not mark its (older) answer as fresh
export const dropPromptCache = () => { cache.t = 0; gen++; };      // Library calls this after saving, so the next "@" sees the change at once
async function refresh(onDone) {
  if (!source || cache.loading || (cache.loaded && Date.now() - cache.t < 30000)) return;
  cache.loading = true; const started = gen;
  const [sk, wf, pr] = await Promise.all([loadSkills(), loadWorkflows(source.ws), loadPrompts()]);
  if (sk) cache.skills = sk;
  if (pr) cache.prompts = pr;
  if (wf) cache.workflows = visibleWorkflows(wf.workflows);
  cache.t = started === gen ? Date.now() : 0; cache.loading = false; cache.loaded = true; onDone();
}
function items() {
  const st = source ? source.getState() : {};
  return buildMentionItems({ projects: st.projects || [], skills: cache.skills, workflows: cache.workflows, servers: st.servers || [], terminals: (st.terms && st.terms.terminals) || [], v2terms: st.v2terms || [], prompts: cache.prompts });
}

/** Wire the menu to a textarea. Safe to call before the app has set a source (the menu simply never opens). */
export function attachMention(ta) {
  let box = null, ctx = null, kind = "all", sel = 0, quiet = false, view = { sections: [], rows: [], counts: {} };
  const close = () => { if (box) { box.remove(); box = null; } ctx = null; };

  function place() {
    if (!box) return;
    const host = ta.closest(".composer") || ta, r = host.getBoundingClientRect(), w = Math.min(560, Math.max(280, r.width));
    box.style.width = w + "px"; box.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + "px";
    // above the box when it fits there (a docked composer), else on whichever side has more room (a centred one); the list scrolls inside the space left
    box.style.maxHeight = ""; const full = box.offsetHeight, up = r.top - 16, down = innerHeight - r.bottom - 16, above = up >= full || up >= down, room = Math.max(160, above ? up : down), mh = Math.min(full, room);
    box.style.maxHeight = room + "px";
    box.style.top = (above ? Math.max(8, r.top - mh - 8) : Math.min(r.bottom + 8, innerHeight - mh - 8)) + "px";
  }

  function insert(row) {
    if (!ctx || !row) return;
    const r = row.kind === "prompt" ? insertPrompt(ta.value, ctx.start, ta.selectionStart, row.body) : insertMention(ta.value, ctx.start, ta.selectionStart, row.name);
    close(); ta.value = r.text; ta.setSelectionRange(r.caret, r.caret); ta.focus();
    quiet = row.kind === "prompt";                              // a pasted prompt may contain "@word"; that must not reopen the menu
    try { ta.dispatchEvent(new Event("input", { bubbles: true })); } finally { quiet = false; }      // the flag lives only for this one event, so it can never swallow a real keystroke
  }

  function draw() {
    if (!ctx) return;
    const all = items();
    view = filterMentions(all, { kind, query: ctx.query });
    const total = Object.values(filterMentions(all, { kind: "all", query: ctx.query }).counts).reduce((a, b) => a + b, 0);
    // Nothing matches what you typed: close, so ordinary "@" text is never trapped. An empty list with no query says why it is empty.
    if (!view.rows.length && ctx.query.trim() && cache.loaded && !cache.loading) { close(); return; }
    sel = Math.min(sel, Math.max(0, view.rows.length - 1));
    if (!box) { box = h("div", { class: "mn", role: "listbox", "aria-label": "Mention" }); box.addEventListener("mousedown", (e) => e.preventDefault()); document.body.append(box); }
    const tabs = h("div", { class: "mn-tabs", role: "tablist" }, ...KINDS.map(([k, label]) => h("button", { type: "button", role: "tab", class: "mn-tab" + (kind === k ? " on" : ""), "aria-selected": String(kind === k), onClick: () => { kind = k; sel = 0; draw(); } }, label)));
    const body = h("div", { class: "mn-body" });
    let i = 0;
    for (const s of view.sections) {
      body.append(h("div", { class: "mn-gt" }, s.title));
      for (const r of s.rows) {
        const idx = i++;
        body.append(h("button", { type: "button", role: "option", class: "mn-row" + (idx === sel ? " on" : ""), "aria-selected": String(idx === sel), dataset: { idx: String(idx) }, onClick: () => insert(r) },
          h("span", { class: "dot" + (r.running ? " dot--running" : ""), style: { background: r.dot } }),
          h("span", { class: "mn-m" }, h("b", null, r.name), r.detail ? h("small", null, r.detail) : null),
          r.note ? h("span", { class: "mn-note" + (r.tone ? " " + r.tone : "") }, r.note) : null));
      }
    }
    if (!view.rows.length) body.append(h("div", { class: "mn-empty" }, cache.loading || !cache.loaded ? "Loading…" : kind === "all" ? (total ? "No match" : "Nothing to mention yet") : EMPTY_TEXT[kind] || "Nothing here"));
    box.replaceChildren(tabs, body, h("div", { class: "mn-foot" },
      h("span", null, h("b", null, "Server"), " runs the work on that machine. ", h("b", null, "Agent"), " lets this chat read from it or hand work to it. ", h("b", null, "Prompt"), " pastes its text into the message."),
      h("span", { class: "mono" }, "↑↓ move · ↵ insert · esc close")));
    place();
    const cur = box.querySelector(".mn-row.on"); if (cur) cur.scrollIntoView({ block: "nearest" });
  }

  function check() {
    if (!source) return close();
    const m = mentionAt(ta.value, ta.selectionStart);
    if (!m || ta.selectionStart !== ta.selectionEnd) return close();
    const fresh = !ctx || ctx.start !== m.start;
    ctx = m; if (fresh) { sel = 0; kind = "all"; }
    refresh(() => draw()); draw();
  }

  ta.addEventListener("input", (e) => { if (quiet) { quiet = false; return; } if (!e.isComposing) check(); });
  ta.addEventListener("click", check);
  ta.addEventListener("keyup", (e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) check(); });
  ta.addEventListener("blur", () => setTimeout(close, 120));
  ta.addEventListener("keydown", (e) => {
    if (!box || e.isComposing) return;
    const n = view.rows.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (!n) return; e.preventDefault(); e.stopImmediatePropagation(); sel = (sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n; draw(); }
    else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && n) { e.preventDefault(); e.stopImmediatePropagation(); insert(view.rows[sel]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  }, true);
  addEventListener("resize", place);
  return { close, isOpen: () => !!box };
}
