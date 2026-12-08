// The @ menu in every composer: type "@" at the start of a word (or press the composer's @ button) and the groups Projects, Skills, SSH hosts,
// Agents and Prompts (and any kind a build adds, lib/ticks.js) open above the box (ui/composerMenu.js). Arrow keys move, Enter or Tab inserts
// "@name", Esc closes. The lists are real: the store (projects, servers, terminals, chats), /api/v2/skills and /api/v2/prompts, refreshed when the menu
// opens. The inserted text is a plain "@name" in the message.
import { loadSkills, loadPrompts } from "../lib/data.js";
import { gateCtx } from "../lib/features.js";
import { mentionAt, insertMention, insertPrompt, buildMentionItems, filterMentions, mentionGroups, menuMove } from "../lib/mentionData.js";
import { extraKinds } from "../lib/ticks.js";
import { createComposerMenu } from "./composerMenu.js";

let source = null;                 // { ws, getState } set once by app.js
export const setMentionSource = (s) => { source = s; };

const cache = { t: 0, skills: [], prompts: [], loading: false, loaded: false };
let gen = 0;                                                  // bumped by dropPromptCache; a refresh that started before it must not mark its (older) answer as fresh
export const dropPromptCache = () => { cache.t = 0; gen++; };      // Library calls this after saving, so the next "@" sees the change at once
async function refresh(onDone) {
  if (!source || cache.loading || (cache.loaded && Date.now() - cache.t < 30000)) return;
  cache.loading = true; const started = gen;
  const [sk, pr] = await Promise.all([loadSkills(), loadPrompts()]);
  if (sk) cache.skills = sk;
  if (pr) cache.prompts = pr;
  cache.t = started === gen ? Date.now() : 0; cache.loading = false; cache.loaded = true; onDone();
}
/** The capability gate of the engine this page talks to (its hello's features; none in public Byx). */
const gateOf = (st) => gateCtx({ features: st.features, mode: st.mode, linked: st.linked, switchOn: false });
function items(st) {
  return buildMentionItems({ projects: st.projects || [], skills: cache.skills, servers: st.servers || [], terminals: (st.terms && st.terms.terminals) || [], v2terms: st.v2terms || [], prompts: cache.prompts,
    extra: extraKinds(gateOf(st)).map((k) => ({ kind: k.type, list: k.list(st) })) });
}

/** Wire the menu to a textarea. Safe to call before the app has set a source (the menu simply never opens). Returns { open, close, isOpen }. */
export function attachMention(ta) {
  let ctx = null, sel = 0, quiet = false, rows = [];
  const menu = createComposerMenu(ta, () => ta.closest(".composer"), "Mention");
  const close = () => { menu.close(); ctx = null; };

  function insert(row) {
    if (!ctx || !row) return;
    const r = row.kind === "prompt" ? insertPrompt(ta.value, ctx.start, ta.selectionStart, row.body) : insertMention(ta.value, ctx.start, ta.selectionStart, row.name);
    close(); ta.value = r.text; ta.setSelectionRange(r.caret, r.caret); ta.focus();
    quiet = row.kind === "prompt";                              // a pasted prompt may contain "@word"; that must not reopen the menu
    try { ta.dispatchEvent(new Event("input", { bubbles: true })); } finally { quiet = false; }      // the flag lives only for this one event, so it can never swallow a real keystroke
  }

  function draw() {
    if (!ctx || !source) return;
    const st = source.getState() || {}, groups = mentionGroups(gateOf(st)), all = items(st);
    const view = filterMentions(all, { kind: "all", query: ctx.query, groups });
    // Nothing matches what you typed: close, so ordinary "@" text is never trapped. An empty list with no query says why it is empty.
    if (!view.rows.length && ctx.query.trim() && cache.loaded && !cache.loading) { close(); return; }
    rows = view.rows; sel = Math.min(sel, Math.max(0, rows.length - 1));
    const sections = view.sections.map((s) => ({ title: s.title, more: s.more, rows: s.rows.map((r) => ({ ...r, label: r.kind === "prompt" ? r.name : "@" + r.name, badge: r.note, tone: r.tone })) }));
    // the rows keep their place in the flat list, so a click picks the same row the keyboard would
    let k = 0; for (const s of sections) for (const r of s.rows) { const src = rows[k++]; r.pick = src; }
    menu.draw(sections, sel, (r) => insert(r.pick), { empty: cache.loading || !cache.loaded ? "Loading…" : "Nothing to mention yet" });
  }

  function check() {
    if (!source) return close();
    const m = mentionAt(ta.value, ta.selectionStart);
    if (!m || ta.selectionStart !== ta.selectionEnd) return close();
    const fresh = !ctx || ctx.start !== m.start;
    ctx = m; if (fresh) sel = 0;
    refresh(() => draw()); draw();
  }
  /** The composer's @ button: put "@" at the caret (after a space when it follows a word) and open the menu. */
  function open() {
    const s = ta.selectionStart == null ? ta.value.length : ta.selectionStart, e = ta.selectionEnd == null ? s : ta.selectionEnd;
    const pre = s > 0 && !/\s/.test(ta.value[s - 1]) ? " " : "", ins = pre + "@";
    ta.value = ta.value.slice(0, s) + ins + ta.value.slice(e); ta.focus(); ta.setSelectionRange(s + ins.length, s + ins.length);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }

  ta.addEventListener("input", (e) => { if (quiet) { quiet = false; return; } if (!e.isComposing) check(); });
  ta.addEventListener("click", check);
  ta.addEventListener("keyup", (e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) check(); });
  ta.addEventListener("blur", () => setTimeout(close, 120));
  ta.addEventListener("keydown", (e) => {
    if (!menu.isOpen() || e.isComposing) return;
    const n = rows.length, j = menuMove(sel, n, e.key);
    if (j >= 0) { e.preventDefault(); e.stopImmediatePropagation(); sel = j; draw(); }
    else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && n) { e.preventDefault(); e.stopImmediatePropagation(); insert(rows[sel]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  }, true);
  return { open, close, isOpen: () => menu.isOpen() };
}
