"use strict";
// Settings › Project folders: the folders Byx looks for projects in, the projects the person added (picked) and the git repos they unticked (hidden). One list
// for the whole server, not per login: it decides where a terminal may start (src/terminals/bridge/create.ts allowedFolder only accepts home or a listed project).
// Kept in <data>/project-folders.json: { roots, picked, hidden, extras }.
//   - Before anything is saved, the list is the old single root: BYX_PROJECTS, else the per-OS guess (src/platform/dirs.ts). The file is first written on a change.
//   - BYX_PROJECTS, when set, is always the first folder and is locked (Remove is refused: it is the service's own setting, changed where it was set).
//   - picked: a local folder, or any project outside every folder. A git repo inside a folder is listed by itself unless it is in hidden.
//   - extras is the older name for picked: it is read when there is no picked, and written with the same paths so an older Byx still reads the file.
// discover.js does the looking; this file only keeps the lists (and "Turn on Git" on a listed local folder).
//   createProjectFolders({ file, envRoot, guess, home, log, audit })
//     roots()  picked()  hidden()   the paths, in order (envRoot first when set); extras() is picked()
//     view()                        { roots: [{ path, locked }], picked, extras, hidden } for Settings
//     addRoot(p) removeRoot(p) addExtra(p, { listed }) removeExtra(p)   -> { ok: true } | { ok: false, error }
//     addMany({ paths, hide }, { auto, found })   the ticked and unticked folders of the discover list
//     turnOnGit(p, { listed, by })                `git init -b main` in a listed local folder
const fs = require("fs"), path = require("path"), os = require("os");
const { checkFolder, gitDirsOf, sameFolder, gitInit } = require("./projects");
const { projectSignals } = require("./discover");

const MAX_ROOTS = 20, MAX_EXTRAS = 200, MAX_HIDDEN = 3000;

function createProjectFolders({ file, envRoot = "", guess = "", home = os.homedir(), log = () => {}, audit = () => {} }) {
  const env = String(envRoot || "").trim() ? path.resolve(String(envRoot).trim()) : "";
  let saved = null;      // { roots, picked, hidden } as read from the file, or null while nothing has been saved
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    const strs = (a, n) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && path.isAbsolute(x)).slice(0, n) : []);
    if (j && typeof j === "object") saved = { roots: strs(j.roots, MAX_ROOTS), picked: strs(Array.isArray(j.picked) ? j.picked : j.extras, MAX_EXTRAS), hidden: strs(j.hidden, MAX_HIDDEN) };
  } catch (e) { if (e && e.code !== "ENOENT") log("project folders: could not read " + file + " (" + (e.code || e.message) + "), starting from the default"); }
  // the folders the person chose (before any change: the guess, unless BYX_PROJECTS is set, which then replaces it as before), never BYX_PROJECTS itself
  const own = () => (saved ? saved.roots : guess && !env ? [path.resolve(guess)] : []).filter((p) => !(env && sameFolder(p, env)));
  const roots = () => (env ? [env, ...own()] : own());
  const picked = () => (saved ? saved.picked.slice() : []);
  const hidden = () => (saved ? saved.hidden.slice() : []);
  const save = (next) => {
    const tmp = file + "." + process.pid + ".tmp";
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify({ ...next, extras: next.picked }, null, 2)); fs.renameSync(tmp, file);
    saved = next;
  };
  const change = (patch, what) => { try { save({ roots: own(), picked: picked(), hidden: hidden(), ...patch }); log("project folders: " + what); return { ok: true }; } catch (e) { return { ok: false, error: "could not save the list: " + (e.code || e.message) }; } };
  const has = (list, p) => list.some((x) => sameFolder(x, p));
  const without = (list, p) => list.filter((x) => !sameFolder(x, p));
  // a folder Byx can list: a git repo, or a folder with a project file (never the home folder for a file alone: a new chat starts there anyway)
  const isProject = (p) => !!gitDirsOf(p) || (!sameFolder(p, home) && projectSignals(p).length > 0);

  function addRoot(raw) {
    const c = checkFolder(raw, { home }); if (c.error) return { ok: false, error: c.error };
    if (has(roots(), c.path)) return { ok: false, error: c.path + " is already in the list" };
    if (own().length >= MAX_ROOTS) return { ok: false, error: "at most " + MAX_ROOTS + " folders" };
    return change({ roots: [...own(), c.path], picked: without(picked(), c.path) }, "added " + c.path);
  }
  function removeRoot(raw) {
    const p = String(raw || "");
    if (env && sameFolder(p, env)) return { ok: false, error: "this folder is set by BYX_PROJECTS: change it where Byx's settings are kept (docs/SETTINGS.md)" };
    if (!has(own(), p)) return { ok: false, error: "that folder is not in the list" };
    return change({ roots: without(own(), p) }, "removed " + p);
  }
  // listed(path) -> true when a project already covers it (server.js: inside a scanned project); the new chat then just uses that project
  function addExtra(raw, { listed = () => false } = {}) {
    const c = checkFolder(raw, { home }); if (c.error) return { ok: false, error: c.error };
    if (!isProject(c.path)) return { ok: false, error: c.path + " is not a project folder: it has no .git and no project file (package.json, CLAUDE.md and the like)", code: "not_git" };
    const unhidden = has(hidden(), c.path);
    if (unhidden) { const r = change({ hidden: without(hidden(), c.path) }, "showing " + c.path + " again"); if (!r.ok) return r; }
    if (has(picked(), c.path)) return { ok: true, path: c.path };
    if (listed(c.path)) return { ok: true, path: c.path, ...(unhidden ? {} : { already: true }) };
    if (picked().length >= MAX_EXTRAS) return { ok: false, error: "at most " + MAX_EXTRAS + " added projects" };
    const r = change({ picked: [...picked(), c.path] }, "remembered the project " + c.path);
    return r.ok ? { ok: true, path: c.path } : r;
  }
  function removeExtra(raw) {
    const p = String(raw || "");
    if (!has(picked(), p)) return { ok: false, error: "that project is not in the list" };
    return change({ picked: without(picked(), p) }, "forgot the project " + p);
  }
  // paths: ticked folders; hide: unticked git repos. auto(p): a repo a folder lists by itself (ticking it only un-hides it). found(p): discovery offered it
  // (a folder a chat ran in may have no project file). Nothing is saved when any path is refused.
  function addMany({ paths, hide } = {}, { auto = () => false, found = () => false } = {}) {
    const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && path.isAbsolute(x)) : []);
    let next = picked(), off = hidden();
    for (const raw of strs(paths)) {
      const c = checkFolder(raw, { home }); if (c.error) return { ok: false, error: c.error };
      if (!isProject(c.path) && !found(c.path)) return { ok: false, error: c.path + " is not a project folder", code: "not_git" };
      off = without(off, c.path);
      if (!auto(c.path) && !has(next, c.path)) next = [...next, c.path];
    }
    for (const raw of strs(hide)) {
      const p = path.resolve(raw);
      next = without(next, p);
      if (!has(off, p)) off = [...off, p];
    }
    if (next.length > MAX_EXTRAS) return { ok: false, error: "at most " + MAX_EXTRAS + " added projects" };
    if (off.length > MAX_HIDDEN) return { ok: false, error: "at most " + MAX_HIDDEN + " hidden repos" };
    return change({ picked: next, hidden: off }, "added " + strs(paths).length + " and hid " + strs(hide).length + " projects");
  }
  // Only on a local folder Byx lists (listed(p) -> that project, or null), so git is never run anywhere else.
  function turnOnGit(raw, { listed = () => null, by = "you" } = {}) {
    const p = String(raw || ""), pr = p && path.isAbsolute(p) ? listed(p) : null;
    if (!pr) return { ok: false, error: "that folder is not one of your projects" };
    if (pr.kind !== "plain" || gitDirsOf(pr.path)) return { ok: false, error: pr.path + " already has git" };
    const r = gitInit(pr.path);
    if (r.ok) { log("project folders: turned on git in " + pr.path); audit({ kind: "projects", what: "Turned on Git in " + pr.path, who: by, res: "ok" }); }
    return r.ok ? { ok: true, path: pr.path } : r;
  }
  const view = () => ({ roots: roots().map((p) => ({ path: p, locked: !!env && sameFolder(p, env) })), picked: picked(), extras: picked(), hidden: hidden() });
  return { roots, picked, extras: picked, hidden, view, addRoot, removeRoot, addExtra, removeExtra, addMany, turnOnGit };
}

module.exports = { createProjectFolders, MAX_ROOTS, MAX_EXTRAS };
