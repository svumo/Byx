// The / menu in a chat composer: type "/" at the very start of the message and the commands of the chat's tool (Claude Code, Codex or Copilot) open as a panel
// joined to the top of the composer (same width, one outline), with the person's skills for Claude. One line per command. Arrow keys move, Enter or Tab puts
// "/name " in the box (it does not send), Esc closes. What each command does and how the chat treats it: lib/slashData.js (catalogue: lib/slashCatalog.js).
import { h } from "../lib/dom.js";
import { loadSkills } from "../lib/data.js";
import { slashAt, slashRows, filterSlash, badgeOf } from "../lib/slashData.js";

const cache = { t: 0, skills: [], loading: false };
async function refresh(onDone) {
  if (cache.loading || Date.now() - cache.t < 60000) return;
  cache.loading = true; const sk = await loadSkills(); if (sk) cache.skills = sk; cache.t = Date.now(); cache.loading = false; onDone();
}
const TAG = { warn: "Terminal", skill: "Skill", acc: "Control" };

/** getTool() -> "claude" | "codex" | "copilot" | "" (no menu). */
export function attachSlash(ta, getTool) {
  let box = null, list = null, ctx = null, sel = 0, rows = [];
  const host = () => ta.closest(".composer");
  const close = () => { if (box) { box.remove(); box = null; list = null; const c = host(); if (c) c.classList.remove("composer--sl"); } ctx = null; };
  function insert(r) {
    if (!r) return;
    const rest = ta.value.replace(/^\/\S*/, "").replace(/^\s*/, "");
    ta.value = r.name + " " + rest; const c = r.name.length + 1; close(); ta.setSelectionRange(c, c); ta.focus();
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function draw() {
    if (!ctx) return;
    const tool = getTool(), c = host(); if (!tool || !c) return close();
    rows = filterSlash(slashRows(tool, cache.skills), ctx.query).slice(0, 60);
    if (!rows.length && ctx.query) return close();      // no command by that name: ordinary text starting with / is never trapped
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    if (!box) {
      list = h("div", { class: "sl-list", role: "listbox", "aria-label": "Commands" });
      const label = { claude: "Claude Code", codex: "Codex", copilot: "Copilot CLI" }[tool] || tool;
      box = h("div", { class: "sl" }, list, h("div", { class: "sl-foot" }, h("span", null, label + " commands"), h("span", { class: "mono" }, "↑↓  ↵ pick  esc")));
      box.addEventListener("mousedown", (e) => e.preventDefault());
      c.classList.add("composer--sl"); c.prepend(box);
    }
    list.replaceChildren(...rows.map((r, i) => {
      const b = badgeOf(r);
      return h("button", { type: "button", role: "option", class: "sl-row" + (i === sel ? " on" : "") + (r.tr === "block" ? " off" : ""), "aria-selected": String(i === sel), title: [r.name + (r.args ? " " + r.args : ""), r.what, b.text, r.note].filter(Boolean).join("\n"), onClick: () => insert(r) },
        h("span", { class: "sl-n" }, r.name), h("span", { class: "sl-w" }, r.what),
        TAG[b.tone] ? h("span", { class: "sl-b sl-b--" + b.tone }, TAG[b.tone]) : null);
    }));
    if (!rows.length) list.append(h("div", { class: "sl-empty" }, "Loading…"));
    const cur = list.querySelector(".sl-row.on"); if (cur) cur.scrollIntoView({ block: "nearest" });
  }
  function check() {
    const m = slashAt(ta.value, ta.selectionStart);
    if (!m || ta.selectionStart !== ta.selectionEnd || !getTool()) return close();
    const fresh = !ctx; ctx = m; if (fresh) sel = 0;
    refresh(() => draw()); draw();
  }
  ta.addEventListener("input", (e) => { if (!e.isComposing) check(); });
  ta.addEventListener("click", check);
  ta.addEventListener("keyup", (e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) check(); });
  ta.addEventListener("blur", () => setTimeout(close, 120));
  ta.addEventListener("keydown", (e) => {
    if (!box || e.isComposing) return;
    const n = rows.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (!n) return; e.preventDefault(); e.stopImmediatePropagation(); sel = (sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n; draw(); }
    else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && n) {
      if (e.key === "Enter" && ta.value.trim() === rows[sel].name) { close(); return; }      // the whole command is already typed: Enter sends it as usual
      e.preventDefault(); e.stopImmediatePropagation(); insert(rows[sel]);
    }
    else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  }, true);
  return { close, isOpen: () => !!box };
}