"use strict";
// Settings › Project folders: the folders Byx looks for projects in, and the extra projects (one repo each) kept outside them. One list for the whole server,
// not per login: it decides where a terminal may start (src/terminals/bridge/create.ts allowedFolder only accepts home or a listed project).
// Kept in <data>/project-folders.json: { roots: [path, ...], extras: [path, ...] }.
//   - Before anything is saved, the list is the old single root: BYX_PROJECTS, else the per-OS guess (src/platform/dirs.ts). The file is first written on a change.
//   - BYX_PROJECTS, when set, is always the first folder and is locked (Remove is refused: it is the service's own setting, changed where it was set).
//   - An extra project is a git repo picked for a new chat outside every folder (New chat's folder sheet, "Add as a project"). One inside a folder is refused:
//     it is already listed.
// projects.js does the scanning (scanRoots) and the folder check (checkFolder); this file only keeps the two lists.
//   createProjectFolders({ file, envRoot, guess, home, log })
//     roots()  extras()         the paths, in order (envRoot first when set)
//     view()                    { roots: [{ path, locked }], extras: [path] } for Settings
//     addRoot(p) removeRoot(p) addExtra(p, { listed }) removeExtra(p)   -> { ok: true } | { ok: false, error }
const fs = require("fs"), path = require("path"), os = require("os");
const { checkFolder, gitDirsOf, sameFolder } = require("./projects");

const MAX_ROOTS = 20, MAX_EXTRAS = 200;

function createProjectFolders({ file, envRoot = "", guess = "", home = os.homedir(), log = () => {} }) {
  const env = String(envRoot || "").trim() ? path.resolve(String(envRoot).trim()) : "";
  let saved = null;      // { roots, extras } as read from the file, or null while nothing has been saved
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    const strs = (a, n) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && path.isAbsolute(x)).slice(0, n) : []);
    if (j && typeof j === "object") saved = { roots: strs(j.roots, MAX_ROOTS), extras: strs(j.extras, MAX_EXTRAS) };
  } catch (e) { if (e && e.code !== "ENOENT") log("project folders: could not read " + file + " (" + (e.code || e.message) + "), starting from the default"); }
  // the folders the person chose (before any change: the guess, unless BYX_PROJECTS is set, which then replaces it as before), never BYX_PROJECTS itself
  const own = () => (saved ? saved.roots : guess && !env ? [path.resolve(guess)] : []).filter((p) => !(env && sameFolder(p, env)));
  const roots = () => (env ? [env, ...own()] : own());
  const extras = () => (saved ? saved.extras.slice() : []);
  const save = (next) => {
    const tmp = file + "." + process.pid + ".tmp";
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(next, null, 2)); fs.renameSync(tmp, file);
    saved = next;
  };
  const change = (next, what) => { try { save(next); log("project folders: " + what); return { ok: true }; } catch (e) { return { ok: false, error: "could not save the list: " + (e.code || e.message) }; } };
  const has = (list, p) => list.some((x) => sameFolder(x, p));

  function addRoot(raw) {
    const c = checkFolder(raw, { home }); if (c.error) return { ok: false, error: c.error };
    if (has(roots(), c.path)) return { ok: false, error: c.path + " is already in the list" };
    if (own().length >= MAX_ROOTS) return { ok: false, error: "at most " + MAX_ROOTS + " folders" };
    return change({ roots: [...own(), c.path], extras: extras().filter((x) => !sameFolder(x, c.path)) }, "added " + c.path);
  }
  function removeRoot(raw) {
    const p = String(raw || "");
    if (env && sameFolder(p, env)) return { ok: false, error: "this folder is set by BYX_PROJECTS: change it where Byx's settings are kept (docs/SETTINGS.md)" };
    if (!has(own(), p)) return { ok: false, error: "that folder is not in the list" };
    return change({ roots: own().filter((x) => !sameFolder(x, p)), extras: extras() }, "removed " + p);
  }
  // listed(path) -> true when a project already covers it (server.js: inside a scanned project); the new chat then just uses that project
  function addExtra(raw, { listed = () => false } = {}) {
    const c = checkFolder(raw, { home }); if (c.error) return { ok: false, error: c.error };
    if (!gitDirsOf(c.path)) return { ok: false, error: c.path + " is not a git repo (it has no .git): only a repo can be a project", code: "not_git" };
    if (has(extras(), c.path)) return { ok: true, path: c.path };
    if (listed(c.path)) return { ok: true, path: c.path, already: true };
    if (extras().length >= MAX_EXTRAS) return { ok: false, error: "at most " + MAX_EXTRAS + " extra projects" };
    const r = change({ roots: own(), extras: [...extras(), c.path] }, "remembered the project " + c.path);
    return r.ok ? { ok: true, path: c.path } : r;
  }
  function removeExtra(raw) {
    const p = String(raw || "");
    if (!has(extras(), p)) return { ok: false, error: "that project is not in the list" };
    return change({ roots: own(), extras: extras().filter((x) => !sameFolder(x, p)) }, "forgot the project " + p);
  }
  const view = () => ({ roots: roots().map((p) => ({ path: p, locked: !!env && sameFolder(p, env) })), extras: extras() });
  return { roots, extras, view, addRoot, removeRoot, addExtra, removeExtra };
}

module.exports = { createProjectFolders, MAX_ROOTS, MAX_EXTRAS };
