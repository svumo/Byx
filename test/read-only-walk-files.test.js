"use strict";
// The Files tab of a Read only paired device, in chats that run in all kinds of folders (home, the memory store, a login folder, a worktree of the store): each folder and file below, whole,
// its diff and the list of changes, on the server of helpers/read-only-walk.js. How git ties folders together is in v2-files-private.test.js.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { walkRig } = require("./helpers/read-only-walk");

/** Every file and folder below a chat's folder, as the Files tab would be asked for them. */
function below(dir, rel = "", out = { dirs: [""], files: [] }) {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + "/" + e.name : e.name; if (e.name === ".git" || r.split("/").length > 4) continue;
    if (fs.statSync(path.join(dir, r)).isDirectory()) { out.dirs.push(r); below(dir, r, out); } else out.files.push(r);
  }
  return out;
}

test("the Files tab keeps to the short view for a Read only device, in any chat; Full control gets the whole", { timeout: 170000 }, async (t) => {
  const { P, get, note, each, check } = await walkRig(t);
  const visible = [];
  for (const [id, dir] of Object.entries(P.folders)) {
    const at = "/api/v2/term/" + id + "/", tree = id === "t2" ? { dirs: ["", "box", "box/room", "box/room/zqshared"], files: ["box/room/zqmcp.json", "accounts.json"] } : below(dir);
    const urls = [at + "changes", ...tree.dirs.map((d) => at + "files?path=" + encodeURIComponent(d)), ...tree.files.flatMap((f) => ["file?path=", "diff?path=", ...(id === "t3" ? ["file?raw=1&path="] : [])].map((x) => at + x + encodeURIComponent(f)))];
    const ask = (k) => async (p) => { const r = await get(k, p); note(k, "files of chat " + id + ": " + decodeURIComponent(p.slice(at.length)), r.body); if (k === "read" && r.status === 200) visible.push(r.body); };
    await each(urls, ask("read")); if (id === "t3") await each(urls.filter((p) => !/raw=1|diff/.test(p)), ask("full"));      // t3's folder holds every one of them
  }
  for (const w of ["projectword", "editedword", "projectcmd", "plainword", "changedword"]) assert.ok(visible.some((b) => b.includes(w)), "a project's own files stay visible: " + w);
  check("in the Files tab", ["zqloginfile", "zqrules", "zqagent", "zqorigin", "zqsecond", "zqtoolcmd", "zqservercmd", "zqgone", "zqshared", "zqlibrary", "zqmemory", "zqplainlogin", ...(process.platform === "linux" ? ["zqchromename", "zqchromefolder"] : [])]);      // (elsewhere Chrome's folder is not below a chat's folder)
});
