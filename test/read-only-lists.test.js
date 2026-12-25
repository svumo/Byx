"use strict";
// The project lists of a Read only paired device, on the server of helpers/read-only-walk.js: the places it is not shown are worked out once for each answer, not once for each folder (a long
// list would hold up the whole Server), and "Look again" leaves them out wherever it names a folder: the finds, the folders with nothing in them, the ones that could not be read.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { walkRig, J } = require("./helpers/read-only-walk");
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

test("a Read only device's project lists: one look-up for any number of folders, protected ones left out of every part, a project without git still there", { timeout: 300000 }, async (t) => {
  const { s, get } = await walkRig(t, { nodeArgs: ["--require", path.join(__dirname, "helpers", "count-lists.js")], more: (home) => {
    const at = (...n) => path.join(home, "box", ...n), f = path.join(home, "accounts.json"), all = JSON.parse(fs.readFileSync(f, "utf8"));
    put(at("projects", "zqbare", "CACHE"), "x"); put(at("projects", "empty", "CACHE"), "x"); put(at("projects", "nogit", "package.json"), "{}"); fs.mkdirSync(at("zqshut")); fs.mkdirSync(at("zqshut-too")); put(at("zqpicked", "package.json"), "{}"); fs.mkdirSync(at("projects", "off", ".git"), { recursive: true });
    const t = path.join(home, "terminals", "terminals.json"), j = JSON.parse(fs.readFileSync(t, "utf8")); j.terminals.push({ ...j.terminals[0], id: "t20", cwd: path.join(home, ".claude-zqfound") }); fs.writeFileSync(t, JSON.stringify(j));      // a chat in a login folder that is no account
   
    for (const [id, dir] of [["bare", at("projects", "zqbare")], ["shut", at("zqshut")], ["picked", at("zqpicked")]]) all.accounts.push({ id, label: id, kind: "claude", configDir: dir }); fs.writeFileSync(f, JSON.stringify(all));
  } });
  const box = path.join(s.home, "box"), at = (...n) => path.join(box, ...n), names = (l) => l.map((p) => path.basename(p)).sort(), add = (op, p) => s.req("POST", "/api/projects/folders", J, JSON.stringify({ op, path: p }));
  for (const [op, p] of [["add-root", at("zqshut")], ["add-root", at("zqshut-too")], ["add-extra", at("projects", "nogit")], ["add-extra", at("zqpicked")]]) { const r = await add(op, p); assert.equal(r.status, 200, r.body); }

  { const r = await s.req("POST", "/api/projects/folders", J, JSON.stringify({ op: "add-many", paths: [], hide: [at("projects", "zqunder"), at("projects", "off")] })); assert.equal(r.status, 200, r.body); }

  const [few1, all1] = [(await get("read", "/api/projects/folders")).json, (await get("full", "/api/projects/folders")).json], paths = (l) => names(l.map((x) => x.path || x));
  for (const [k, seen, every] of [["roots", ["projects", "zqshut-too"], ["projects", "zqshut", "zqshut-too"]], ["picked", ["nogit"], ["nogit", "zqpicked"]], ["extras", ["nogit"], ["nogit", "zqpicked"]], ["hidden", ["off"], ["off", "zqunder"]]]) assert.deepEqual([paths(few1[k]), paths(all1[k])], [seen, every], "folders: " + k);
  assert.deepEqual([paths((await get("read", "/api/projects")).json.roots), paths((await get("full", "/api/projects")).json.roots)], [["projects", "zqshut-too"], ["projects", "zqshut", "zqshut-too"]]);
  assert.deepEqual([(await get("read", "/api/v2/term/t20/files")).status, (await get("full", "/api/v2/term/t20/files")).status], [403, 200], "a login folder that is only found, not listed");

  const [mine, whole] = [(await get("read", "/api/projects/discover")).json, (await get("full", "/api/projects/discover")).json];
  assert.ok(names(whole.notAddedPaths).includes("zqbare") && names(whole.notAddedPaths).includes("empty"), "Full control: " + whole.notAddedPaths); assert.deepEqual(names(mine.notAddedPaths), names(whole.notAddedPaths).filter((n) => n !== "zqbare"));
  assert.deepEqual([names(whole.refused.map((r) => r.path)), names(mine.refused.map((r) => r.path))], [["zqshut", "zqshut-too"], ["zqshut-too"]], "a folder that could not be read");
  assert.ok(whole.lookedIn.includes(at("zqshut")) && !mine.lookedIn.includes(at("zqshut")));
  for (const p of ["/api/projects", "/api/projects/folders", "/api/terminals"]) { const row = async (k) => (await get(k, p)).json.projects.find((x) => (x.name || x) === "nogit"); assert.ok(await row("read"), p + ": a project without git"); assert.deepEqual(await row("read"), await row("full"), p); }
  assert.deepEqual(mine.candidates.find((c) => c.name === "nogit"), whole.candidates.find((c) => c.name === "nogit")); assert.ok(mine.candidates.some((c) => c.name === "nogit"));

  const counted = () => { try { return Number(fs.readFileSync(path.join(s.home, "counted"), "utf8")); } catch { return 0; } };
  const LISTS = ["/api/projects/discover", "/api/projects", "/api/projects/folders", "/api/terminals", "/api/v2/flows", "/api/v2/skills", "/api/v2/attachments", "/api/v2/settings", "/api/v2/term/t1/files", "/api/v2/term/t1/changes"];
  const cost = async (k) => { const out = {}; for (const p of LISTS) { const from = counted(), r = await get(k, p); assert.equal(r.status, 200, p + " " + r.body); out[p] = counted() - from; } return out; };
  await cost("read"); const few = await cost("read");
  for (let i = 0; i < 60; i++) { put(at("projects", "more" + i, ".git", "HEAD"), "ref: refs/heads/main\n"); put(at("projects", "proj", "file" + i + ".txt"), "x"); }
  let listed = 0; for (let i = 0; i < 300 && listed <= 60; i++) { listed = (await get("full", "/api/projects")).json.projects.length; if (listed <= 60) await new Promise((r) => setTimeout(r, 100)); } assert.ok(listed > 60);      // the server keeps its own list for 5 s
  const many = await cost("read"); assert.deepEqual(many, few, "as many look-ups with 60 folders and files more"); assert.deepEqual(many, Object.fromEntries(LISTS.map((p) => [p, /flows|settings/.test(p) ? 2 : 1])));      // those two also look up the folder of a run, or of a chat, that is the shared folder
});
