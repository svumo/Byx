// Settings › Project folders: the folders Byx looks for projects in (two levels deep: <folder>/<repo> and <folder>/<group>/<repo>), and the extra projects,
// repos picked for a new chat outside every folder (New chat's folder sheet, "Add as a project"). Server side: project-folders.js and GET / POST
// /api/projects/folders (server.js). A folder set by BYX_PROJECTS is listed first and locked. There is no native folder dialog in Byx Desktop's shell yet
// (New chat's "Pick a folder" is an in-app list of the projects), so a folder is added by typing its path; the server checks it (it exists, it is a folder,
// it is not the disk's root and not ~/Library) and says why in plain words when it refuses. Everything the server sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, armedButton, card } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { byxText } from "../lib/brand.js";

const URL_ = "/api/projects/folders";

/** onProjects(list): the new project list after a change (app.js puts it in the store, so the sidebar and New chat follow at once). */
export function createProjectFolders({ onProjects = () => {} } = {}) {
  let v = null, note = "", noteBad = false, busy = false, loadedAt = 0, draft = "";
  const el = h("div", { class: "grp pfs" });

  async function load(force) {
    if (busy || (!force && v && Date.now() - loadedAt < 15000)) return;
    const r = await getJson(URL_); loadedAt = Date.now();
    v = r && r.ok ? r : v || { failed: true, roots: [], extras: [] };
    draw();
  }
  async function send(op, p, done) {
    busy = true; note = "Working…"; noteBad = false; draw();
    const r = await postJson(URL_, { op, path: p }); busy = false;
    if (r && r.ok) { v = r; note = done; noteBad = false; if (op === "add-root") draft = ""; if (Array.isArray(r.projects)) onProjects(r.projects); }
    else { note = (r && r.error) || "That did not work."; noteBad = true; }
    draw();
  }
  const count = (n) => n + (n === 1 ? " project" : " projects");

  function draw() {
    clear(el);
    el.append(h("h3", null, "Project folders"),
      h("p", { class: "d" }, ...byxText("Byx lists the git repos in these folders as projects: each repo directly in a folder, and the repos one folder further down (a folder per client or per GitHub owner). Chats start only in your home folder or in a project.")));
    if (!v) { el.append(h("p", { class: "d" }, "Loading…")); return; }
    if (v.failed) el.append(h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not load the folders from the server."));
    const projects = Array.isArray(v.projects) ? v.projects : null;
    const inFolder = (root) => (projects ? projects.filter((p) => !p.extra && (p.path === root || p.path.startsWith(root.replace(/[\\/]+$/, "") + (root.includes("\\") ? "\\" : "/")))).length : -1);
    el.append(card(v.roots.length ? v.roots.map((r) => {
      const n = inFolder(r.path);
      return h("div", { class: "li" },
        h("div", { class: "li-t" }, h("b", { class: "mono" }, r.path), h("small", null, ...byxText([r.locked ? "Set by BYX_PROJECTS, so it stays first. Change it where Byx's settings are kept." : "", n >= 0 ? count(n) : ""].filter(Boolean).join(" · ")))),
        r.locked ? h("span", { class: "set-note" }, "Locked") : h("div", { class: "lg-acts" }, armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => send("remove-root", r.path, "Removed. Its repos are no longer projects; nothing on disk was touched.") })));
    }) : [h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, "No folders"), h("small", null, "Only the extra projects below are listed.")))], { list: true }));
    const input = h("input", { class: "field mono", type: "text", name: "project-folder", autocomplete: "off", spellcheck: "false", "aria-label": "Folder path", placeholder: "Full path, like ~/code or C:\\Users\\you\\repos" });
    input.value = draft;
    input.addEventListener("input", () => { draft = input.value; });
    const addIt = () => { if (!busy && draft.trim()) send("add-root", draft.trim(), "Added. Its repos are listed as projects now."); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addIt(); } });
    el.append(h("div", { class: "prov-btns pfs-add" }, input, button("Add folder", { variant: "primary", disabled: busy, onClick: addIt })));
    if (note) el.append(h("p", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note));
    el.append(h("h3", null, "Extra projects"),
      h("p", { class: "d" }, "Repos outside these folders that you picked for a new chat (type the repo's path in New chat's folder list and choose Add as a project)."),
      card(v.extras.length ? v.extras.map((p) => h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", { class: "mono" }, p)),
        h("div", { class: "lg-acts" }, armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => send("remove-extra", p, "Removed from the projects; the repo itself was not touched.") }))))
        : [h("div", { class: "li" }, h("div", { class: "li-t" }, h("small", null, "None yet.")))], { list: true }));
  }

  return { el, update() { if (!v) draw(); load(false); } };
}
