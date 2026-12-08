// The / menu in a chat composer: type "/" at the very start of the message (or press the composer's / button) and the commands of the chat's tool (Claude
// Code, Codex or Copilot) open above the box (ui/composerMenu.js), then "Your skills" for Claude. Arrow keys move, Enter or Tab puts "/name " in the box (it
// does not send), Esc closes. What each command does and how the chat treats it: lib/slashData.js (catalogue: lib/slashCatalog.js).
import { loadSkills } from "../lib/data.js";
import { slashAt, slashRows, filterSlash, badgeOf, slashGroups } from "../lib/slashData.js";
import { menuMove } from "../lib/mentionData.js";
import { createComposerMenu } from "./composerMenu.js";

const cache = { t: 0, skills: [], loading: false };
async function refresh(onDone) {
  if (cache.loading || Date.now() - cache.t < 60000) return;
  cache.loading = true; const sk = await loadSkills(); if (sk) cache.skills = sk; cache.t = Date.now(); cache.loading = false; onDone();
}
const TAG = { warn: "Terminal", acc: "Control" };

/** getTool() -> "claude" | "codex" | "copilot" | "" (no menu). Returns { open, close, isOpen }. */
export function attachSlash(ta, getTool) {
  let ctx = null, sel = 0, rows = [];
  const menu = createComposerMenu(ta, () => ta.closest(".composer"), "Commands");
  const close = () => { menu.close(); ctx = null; };
  function insert(r) {
    if (!r) return;
    const rest = ta.value.replace(/^\/\S*/, "").replace(/^\s*/, "");
    ta.value = r.name + " " + rest; const c = r.name.length + 1; close(); ta.setSelectionRange(c, c); ta.focus();
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function draw() {
    if (!ctx) return;
    const tool = getTool(); if (!tool || !ta.closest(".composer")) return close();
    const list = filterSlash(slashRows(tool, cache.skills), ctx.query).slice(0, 60);
    if (!list.length && ctx.query) return close();      // no command by that name: ordinary text starting with / is never trapped
    const groups = slashGroups(tool, list);
    rows = groups.flatMap((g) => g.rows);                // the flat order is the drawn order, so the keyboard walks the groups top to bottom
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    const sections = groups.map((g) => ({ title: g.title, rows: g.rows.map((r) => {
      const b = badgeOf(r);
      return { pick: r, label: r.name, detail: r.what, badge: TAG[b.tone] || "", tone: b.tone, off: r.tr === "block", title: [r.name + (r.args ? " " + r.args : ""), r.what, b.text, r.note].filter(Boolean).join("\n") };
    }) }));
    menu.draw(sections, sel, (r) => insert(r.pick), { empty: "Loading…" });
  }
  function check() {
    const m = slashAt(ta.value, ta.selectionStart);
    if (!m || ta.selectionStart !== ta.selectionEnd || !getTool()) return close();
    const fresh = !ctx; ctx = m; if (fresh) sel = 0;
    refresh(() => draw()); draw();
  }
  /** The composer's / button: a command goes at the very start of the message, so put "/" there (once) and open the menu. */
  function open() {
    if (!getTool()) return;
    if (!ta.value.startsWith("/")) ta.value = ta.value.trim() ? "/ " + ta.value.replace(/^\s+/, "") : "/";      // text already there becomes the command's argument
    ta.focus(); ta.setSelectionRange(1, 1);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  ta.addEventListener("input", (e) => { if (!e.isComposing) check(); });
  ta.addEventListener("click", check);
  ta.addEventListener("keyup", (e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) check(); });
  ta.addEventListener("blur", () => setTimeout(close, 120));
  ta.addEventListener("keydown", (e) => {
    if (!menu.isOpen() || e.isComposing) return;
    const n = rows.length, j = menuMove(sel, n, e.key);
    if (j >= 0) { e.preventDefault(); e.stopImmediatePropagation(); sel = j; draw(); }
    else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && n) {
      if (e.key === "Enter" && ta.value.trim() === rows[sel].name) { close(); return; }      // the whole command is already typed: Enter sends it as usual
      e.preventDefault(); e.stopImmediatePropagation(); insert(rows[sel]);
    }
    else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  }, true);
  return { open, close, isOpen: () => menu.isOpen() };
}
