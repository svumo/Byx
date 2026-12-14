// Settings › Project folders: the folders Byx looks for projects in (two levels deep: <folder>/<project> and <folder>/<group>/<project>), the projects as
// Git repos and Local folders (a local folder has a project file and no .git, and can have Git turned on here, only here), and what is on this computer but
// not a project yet (ui/discoverList.js, looked for when this section is opened). Server side: project-folders.js and GET / POST /api/projects/folders (server.js). A folder set by BYX_PROJECTS is listed first and locked. There is no native folder dialog in Byx Desktop's shell yet
// (New chat's "Pick a folder" is an in-app list of the projects), so a folder is added by typing its path; the server checks it (it exists, it is a folder,
// it is not the disk's root and not ~/Library) and says why in plain words when it refuses. Everything the server sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, armedButton, card } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { byxText } from "../lib/brand.js";
import { norm } from "../lib/group.js";
import { createDiscoverList } from "./discoverList.js";

const URL_ = "/api/projects/folders";

/** onProjects(list): the new project list after a change (app.js puts it in the store, so the sidebar and New chat follow at once). */
export function createProjectFolders({ onProjects = () => {} } = {}) {
  let v = null, note = "", noteBad = false, busy = false, loadedAt = 0, draft = "";
  const el = h("div", { class: "grp pfs" });
  const found = createDiscoverList({ onProjects, onAdded: (r) => { v = r; loadedAt = Date.now(); draw(); } });

  async function load(force) {
    if (busy || (!force && v && Date.now() - loadedAt < 15000)) return;
    const r = await getJson(URL_); loadedAt = Date.now();
    v = r && r.ok ? r : v || { failed: true, roots: [], extras: [] };
    draw();
  }
  async function send(op, p, done) {
    busy = true; note = "Working…"; noteBad = false; draw();
    const r = await postJson(URL_, { op, path: p }); busy = false;
    if (r && r.ok) { v = r; note = done; noteBad = false; if (op === "add-root") draft = ""; if (Array.isArray(r.projects)) onProjects(r.projects); found.reload(); }
    else { note = (r && r.error) || "That did not work."; noteBad = true; }
    draw();
  }
  async function hide(p) {
    busy = true; draw();
    const r = await postJson(URL_, { op: "add-many", paths: [], hide: [p.path] }); busy = false;
    if (r && r.ok) { v = r; note = "Removed from the projects; the folder itself was not touched."; noteBad = false; if (Array.isArray(r.projects)) onProjects(r.projects); found.reload(); }
    else { note = (r && r.error) || "That did not work."; noteBad = true; }
    draw();
  }
  const count = (n) => n + (n === 1 ? " project" : " projects");

  function draw() {
    clear(el);
    el.append(h("h3", null, "Project folders"),
      h("p", { class: "d" }, ...byxText("Byx looks in these folders for projects: each folder directly inside one, and one folder further down (a folder per client or per GitHub owner). Git repos are listed by themselves. Local folders (with a project file such as package.json or CLAUDE.md, and no .git) are listed once you add them. Chats start only in your home folder or in a project.")));
    if (!v) { el.append(h("p", { class: "d" }, "Loading…")); return; }
    if (v.failed) el.append(h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not load the folders from the server."));
    const projects = Array.isArray(v.projects) ? v.projects : null;
    const inFolder = (root) => (projects ? projects.filter((p) => !p.extra && (p.path === root || p.path.startsWith(root.replace(/[\\/]+$/, "") + (root.includes("\\") ? "\\" : "/")))).length : -1);
    el.append(card(v.roots.length ? v.roots.map((r) => {
      const n = inFolder(r.path);
      return h("div", { class: "li" },
        h("div", { class: "li-t" }, h("b", { class: "mono" }, r.path), h("small", null, ...byxText([r.locked ? "Set by BYX_PROJECTS, so it stays first. Change it where Byx's settings are kept." : "", n >= 0 ? count(n) : ""].filter(Boolean).join(" · ")))),
        r.locked ? h("span", { class: "set-note" }, "Locked") : h("div", { class: "lg-acts" }, armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => send("remove-root", r.path, "Removed. Its repos are no longer projects; nothing on disk was touched.") })));
    }) : [h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, "No folders"), h("small", null, "Only the projects you added are listed.")))], { list: true }));
    const input = h("input", { class: "field mono", type: "text", name: "project-folder", autocomplete: "off", spellcheck: "false", "aria-label": "Folder path", placeholder: "Full path, like ~/code or C:\\Users\\you\\repos" });
    input.value = draft;
    input.addEventListener("input", () => { draft = input.value; });
    const addIt = () => { if (!busy && draft.trim()) send("add-root", draft.trim(), "Added. Its repos are listed as projects now."); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addIt(); } });
    el.append(h("div", { class: "prov-btns pfs-add" }, input, button("Add folder", { variant: "primary", disabled: busy, onClick: addIt })));
    if (note) el.append(h("p", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note));
    const added = v.picked || v.extras || [];
    const gone = projects ? added.filter((p) => !projects.some((x) => norm(x.path) === norm(p))) : [];
    for (const [title, kind] of [["Git repos", "git"], ["Local folders", "plain"]]) {
      const rows = (projects || []).filter((p) => (p.kind === "plain" ? "plain" : "git") === kind);
      el.append(h("h3", null, title), card(rows.length ? rows.map(projectRow)
        : [h("div", { class: "li" }, h("div", { class: "li-t" }, h("small", null, "None yet.")))], { list: true }));
    }
    if (gone.length) el.append(h("h3", null, "Not found on disk"), card(gone.map((p) => h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", { class: "mono" }, p)),
      h("div", { class: "lg-acts" }, armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => send("remove-extra", p, "Removed from the projects.") })))), { list: true }));
    el.append(h("h3", null, "Add projects"),
      h("p", { class: "d" }, ...byxText("Folders on this computer that are not projects yet: from the folders above and from your Claude Code and Codex chat history. Byx reads only the folder and time of each chat.")),
      found.el);
  }
  function projectRow(p) {
    const remove = () => (p.extra ? send("remove-extra", p.path, "Removed from the projects; the folder itself was not touched.") : hide(p));
    return h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, p.name), h("small", { class: "mono" }, p.path)),
      h("div", { class: "lg-acts" },
        p.kind === "plain" ? armedButton({ label: "Turn on Git", confirmLabel: "Run git init here", variant: "ghost", onConfirm: () => send("turn-on-git", p.path, "Git is on. Nothing was committed.") }) : null,
        armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: remove })));
  }

  // hide(): the section was left, so the next opening looks on disk again
  return { el, update() { if (!v) draw(); load(false); found.start(); }, hide() { found.reset(); } };
}
