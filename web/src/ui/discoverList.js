// The projects on this computer, to tick and add: on Byx Desktop's first run (ui/firstRun.js) and under Settings › Project folders (ui/settingsProjects.js).
// The engine looks (GET /api/projects/discover: folders under the project folders, and the folders Claude Code and Codex chats ran in) only when this list is
// opened or "Look again" is pressed. Adding is POST /api/projects/folders { op: "add-many" }. Everything the engine sends goes in as text.
import { h, clear, put } from "../lib/dom.js";
import { button } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { norm } from "../lib/group.js";
import { groupCandidates, defaultTicks, addLabel, addBody, projectTag } from "../lib/firstRun.js";
import { projectRow, rowGrid } from "./projectRows.js";
import { browseButton } from "./browseFolder.js";

const FOLDERS = "/api/projects/folders";
const MAC_DOC = "https://github.com/svumo/Byx/blob/main/docs/macos.md";
const LATER = "You can change this later in Settings › Project folders.";

/** first: the first run (every candidate, the recent ones ticked, Skip for now); else only what is not a project yet. onAdded(answer): after a change;
 *  onLoaded(): after the engine answered (about() then knows each folder's chats). */
export function createDiscoverList({ first = false, onProjects = () => {}, onAdded = () => {}, onLoaded = () => {} } = {}) {
  let answer = null, ticks = new Set(), seen = new Set(), busy = false, started = false, failed = false;
  let note = "", noteBad = false, finished = "", typing = false, draft = "";
  // ticking changes only the boxes and the Add button: a redraw would lose the list's scroll position and the focus
  const boxes = new Map(), open = new Set();      // open: the groups shown past their first rows
  let count = () => {};
  const el = h("div", { class: "disc" });
  const shown = () => { const g = groupCandidates(answer); return first ? g : { ...g, git: g.git.filter((c) => !c.listed), plain: g.plain.filter((c) => !c.listed) }; };

  async function load() {
    if (busy) return;
    busy = true; started = true; finished = ""; draw();
    const r = await getJson("/api/projects/discover");
    busy = false; failed = !(r && r.ok);
    if (!failed) {
      answer = r;
      const all = groupCandidates(r), rows = [...all.git, ...all.plain], fresh = first ? defaultTicks(rows) : new Set();
      // a folder already on the list keeps what the person did with it; a new one gets the default
      ticks = new Set(rows.filter((c) => (seen.has(c.path) ? ticks.has(c.path) : fresh.has(c.path))).map((c) => c.path));
      seen = new Set(rows.map((c) => c.path));
    }
    draw();
    if (!failed) onLoaded();
  }
  const candidates = () => { const g = groupCandidates(answer); return [...g.git, ...g.plain]; };
  const about = (p) => candidates().find((c) => norm(c.path) === norm(p)) || null;
  // what a Server console's Browse… sheet offers: the listed projects, and the folders recent chats ran in (newest first)
  const known = () => ({ projects: candidates().filter((c) => c.listed), recent: candidates().filter((c) => c.chats > 0).sort((a, b) => b.lastActive - a.lastActive).map((c) => c.path) });
  async function post(body, done) {
    busy = true; note = "Working…"; noteBad = false; draw();
    const r = await postJson(FOLDERS, body);
    busy = false;
    if (r && r.ok) { note = ""; if (Array.isArray(r.projects)) onProjects(r.projects); onAdded(r); done(); }
    else { note = (r && r.error) || "That did not work."; noteBad = true; draw(); }
  }
  function add() {
    const g = shown(), rows = [...g.git, ...g.plain], body = addBody(rows, ticks, first), n = body.paths.length;
    post(body, () => {
      const words = "Added " + n + (n === 1 ? " project." : " projects.");
      if (first) { finished = words; draw(); } else { note = words; load(); }
    });
  }
  const addFolder = () => { const p = draft.trim(); if (p && !busy) post({ op: "add-root", path: p }, () => { typing = false; draft = ""; load(); }); };

  function row(c) {
    const box = h("input", { type: "checkbox", disabled: busy });
    box.checked = ticks.has(c.path);
    boxes.set(c.path, box);
    box.addEventListener("change", () => { if (box.checked) ticks.add(c.path); else ticks.delete(c.path); count(); });
    return projectRow({ el: "label", lead: box, name: c.name, path: c.path, tag: projectTag(c) });
  }
  function group(title, rows, under = null) {
    if (!rows.length) return null;
    const all = (on) => () => { for (const c of rows) { if (on) ticks.add(c.path); else ticks.delete(c.path); const b = boxes.get(c.path); if (b) b.checked = on; } count(); };
    return h("div", { class: "disc-group" },
      h("div", { class: "disc-h" }, h("b", null, title + " (" + rows.length + ")"), h("span", { class: "grow" }),
        h("button", { class: "linkbtn", type: "button", onClick: all(true) }, "Tick all"), h("button", { class: "linkbtn", type: "button", onClick: all(false) }, "None")),
      ...rowGrid(title, rows, row, open),
      under);
  }
  function folderInput() {
    const input = h("input", { class: "field mono", type: "text", name: "discover-folder", autocomplete: "off", spellcheck: "false", "aria-label": "Another folder to look in", placeholder: "Full path, like ~/code or C:\\Users\\you\\repos" });
    input.value = draft;
    input.addEventListener("input", () => { draft = input.value; });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addFolder(); } });
    const browse = browseButton({ disabled: busy, known, onPick: (p) => { draft = p; typing = true; addFolder(); }, onError: (m) => { note = m; noteBad = true; draw(); } });
    return h("div", { class: "disc-add" }, input, browse, button("Look in it", { disabled: busy, onClick: addFolder }));
  }
  function refusedLines() {
    return (answer.refused || []).map((x) => h("p", { class: "prov-note prov-note--bad" }, "Could not look in " + x.path + ": the system refused (" + x.code + ").",
      answer.mac ? [" ", h("a", { class: "linkbtn", href: MAC_DOC, target: "_blank", rel: "noreferrer" }, "How to allow it on macOS")] : null));
  }

  function draw() {
    clear(el); boxes.clear(); count = () => {};
    const again = button("Look again", { variant: "ghost", disabled: busy, onClick: load });
    if (finished) { put(el, h("p", { class: "disc-p", role: "status" }, finished + " " + LATER), h("div", { class: "chipsrow" }, again)); return; }
    put(el, h("div", { class: "chipsrow" },
      answer && answer.lookedIn && answer.lookedIn.length ? [h("span", { class: "disc-p" }, "Looked in"), ...answer.lookedIn.map((x) => h("span", { class: "tag", title: x }, h("span", { class: "tag-l" }, x)))] : null,
      button("Another folder", { variant: "ghost", icon: "plus", disabled: busy, onClick: () => { typing = !typing; draw(); } }), again),
      typing ? folderInput() : null,
      note ? h("p", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note) : null);
    if (failed) put(el, h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not look for projects. Press Look again."));
    if (!answer) { if (!failed) put(el, h("p", { class: "disc-p" }, "Looking for projects…")); return; }
    const g = shown(), rows = [...g.git, ...g.plain], addBtn = button("", { variant: "primary", onClick: add });
    count = () => { const n = rows.filter((c) => ticks.has(c.path)).length; addBtn.textContent = addLabel(n); addBtn.disabled = busy || !n; };
    count();
    put(el,
      rows.length ? h("div", { class: "pgroups" },
        group("Git repos", g.git, first ? h("p", { class: "disc-p" }, "A repo you leave unticked is hidden from your projects.") : null),
        group("Local folders", g.plain)) : null,
      rows.length ? null : h("p", { class: "disc-p" }, first ? "No projects found yet. Add another folder to look in." : "Nothing new to add."),
      g.notAdded ? h("details", { class: "disc-not" }, h("summary", null, "Not added (" + g.notAdded + ")"),
        h("p", { class: "disc-p" }, "These folders have no .git and no project file."), ...(answer.notAddedPaths || []).map((p) => h("small", { class: "mono" }, p))) : null,
      answer.limitReached ? h("p", { class: "disc-p" }, "Scan limit reached, so this list may be incomplete.") : null,
      refusedLines(),
      h("div", { class: "chipsrow" },
        rows.length ? addBtn : null,
        first ? button("Skip for now", { variant: "ghost", disabled: busy, onClick: () => { finished = "Skipped."; draw(); } }) : null),
      first ? h("p", { class: "disc-p" }, LATER) : null);
  }

  draw();
  // start(): looks once, until reset() (the section was left) lets the next opening look again
  return { el, about, known, start() { if (!started) load(); }, reload: load, reset() { started = false; note = ""; typing = false; } };
}
