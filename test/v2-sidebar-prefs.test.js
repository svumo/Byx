// The sidebar's extras (web/src/lib/sidebarPrefs.js): server folders and order, project colours.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "sidebarPrefs.js")).href);
const S = (...a) => a.map((alias) => ({ alias }));

test("servers: folders, order and drops", async () => {
  const P = await lib();
  let lay = { ...P.addFolder({}, "Lab") };
  assert.deepEqual(lay.serverFolders, ["Lab"]);
  assert.match(P.addFolder(lay, "lab").error, /already/); assert.match(P.addFolder(lay, "  ").error, /name/); assert.match(P.addFolder(lay, "a=b").error, /=/);
  const all = ["a", "b", "c", "d"], servers = S(...all);
  // drop c into Lab, then d into Lab before c
  lay = { ...lay, ...P.dropServer(lay, all, "c", "Lab", null) };
  lay = { ...lay, ...P.dropServer(lay, all, "d", "Lab", "c") };
  let t = P.serverTree(servers, lay);
  assert.deepEqual(t.top.map((s) => s.alias), ["a", "b"]); assert.deepEqual(t.folders.map((f) => [f.name, f.servers.map((s) => s.alias)]), [["Lab", ["d", "c"]]]);
  // b before a at the top; This computer drop = before the first top server
  lay = { ...lay, ...P.dropServer(lay, all, "b", "", "a") };
  assert.deepEqual(P.serverTree(servers, lay).top.map((s) => s.alias), ["b", "a"]);
  // c back out to the top, at the end
  lay = { ...lay, ...P.dropServer(lay, all, "c", "", null) };
  t = P.serverTree(servers, lay); assert.deepEqual(t.top.map((s) => s.alias), ["b", "a", "c"]); assert.deepEqual(t.folders[0].servers.map((s) => s.alias), ["d"]);
  // hidden ones are left out; a new server ssh adds later follows the saved ones
  assert.deepEqual(P.serverTree([...servers, { alias: "e" }], lay, new Set(["a"])).top.map((s) => s.alias), ["b", "c", "e"]);
  // folders move and go; their servers return to the top
  lay = { ...lay, ...P.addFolder(lay, "Work") }; lay = { ...lay, ...P.moveFolder(lay, "Work", "Lab") };
  assert.deepEqual(lay.serverFolders, ["Work", "Lab"]);
  lay = { ...lay, ...P.removeFolder(lay, "Lab") };
  t = P.serverTree(servers, lay); assert.deepEqual(t.folders.map((f) => f.name), ["Work"]); assert.ok(t.top.some((s) => s.alias === "d"));
});

test("folders and This computer sit anywhere among the top-level rows; old layouts keep the old order", async () => {
  const P = await lib();
  const servers = S("a", "b", "c"), all = ["a", "b", "c"];
  const kinds = (lay, hidden) => P.serverTree(servers, lay, hidden).rows.map((r) => (r.kind === "home" ? "HOME" : r.kind === "folder" ? "F:" + r.name : r.s.alias));
  assert.equal(P.HOME, "@home"); assert.equal(P.folderKey("ops"), "@f=ops");
  // an old layout (no markers): This computer first, the servers as ordered, then the folders
  let lay = { serverFolders: ["Lab"], serverIn: ["c=Lab"], serverOrder: ["b", "a"] };
  assert.deepEqual(kinds(lay), ["HOME", "b", "a", "F:Lab"]);
  assert.deepEqual(kinds({}), ["HOME", "a", "b", "c"]);
  assert.deepEqual(kinds({ serverFolders: ["X", "Y"] }), ["HOME", "a", "b", "c", "F:X", "F:Y"]);
  // moveTop: a folder above This computer, above a server, above another folder; and the spec's call without the alias list
  lay = { ...lay, ...P.moveTop(lay, P.folderKey("Lab"), P.HOME, all) };
  assert.deepEqual(kinds(lay), ["F:Lab", "HOME", "b", "a"]);
  assert.deepEqual(P.serverTree(servers, lay).rows[0].servers.map((s) => s.alias), ["c"], "the folder keeps its servers");
  lay = { ...lay, ...P.moveTop(lay, P.folderKey("Lab"), "a", all) };
  assert.deepEqual(kinds(lay), ["HOME", "b", "F:Lab", "a"]);
  lay = { ...lay, ...P.moveTop(lay, P.HOME, "a", all) };
  assert.deepEqual(kinds(lay), ["b", "F:Lab", "HOME", "a"], "This computer can be moved too");
  lay = { ...lay, ...P.addFolder(lay, "ops") };
  lay = { ...lay, ...P.moveTop(lay, P.folderKey("ops"), P.HOME) };
  assert.deepEqual(kinds(lay), ["b", "F:Lab", "F:ops", "HOME", "a"]);
  const m = P.moveTop({ serverFolders: ["ops"] }, "@f=ops", "@home");
  assert.ok(m.serverOrder.indexOf("@f=ops") < m.serverOrder.indexOf("@home"), "'@f=ops' before '@home' without the alias list");
  assert.deepEqual(P.moveTop(lay, "@f=none", "@home", all), {}, "an unknown row does not move");
  lay = { ...lay, ...P.moveTop(lay, P.folderKey("ops"), "c", all) };      // c is inside Lab: before that folder
  assert.deepEqual(kinds(lay), ["b", "F:ops", "F:Lab", "HOME", "a"]);
  // a server dropped on This computer goes above it; into a folder it goes last in it
  lay = { ...lay, ...P.dropServer(lay, all, "a", "", P.HOME) };
  assert.deepEqual(kinds(lay), ["b", "F:ops", "F:Lab", "a", "HOME"]);
  lay = { ...lay, ...P.dropServer(lay, all, "b", "Lab", null) };
  assert.deepEqual(kinds(lay), ["F:ops", "F:Lab", "a", "HOME"]);
  assert.deepEqual(P.serverTree(servers, lay).rows[1].servers.map((s) => s.alias), ["c", "b"]);
  // markers do not disturb the order of real servers; hidden ones stay out of the rows
  assert.deepEqual(P.orderServers(servers, ["@home", "c", "@f=ops", "a"]).map((s) => s.alias), ["c", "a", "b"]);
  assert.deepEqual(kinds(lay, new Set(["a"])), ["F:ops", "F:Lab", "HOME"]);
  // removing a folder takes its marker with it
  lay = { ...lay, ...P.removeFolder(lay, "ops") };
  assert.ok(!lay.serverOrder.includes("@f=ops"));
  assert.ok(lay.serverOrder.includes("@home"), "other markers stay");
  assert.deepEqual(kinds(lay), ["F:Lab", "a", "HOME"]);
});

test("custom project colours: the ones in use that are not in the named list, once each", async () => {
  const P = await lib();
  let lay = P.setProjectColor({}, "/a", "#123ABC");
  lay = { ...lay, ...P.setProjectColor(lay, "/b", "#46d6c8") };
  lay = { ...lay, ...P.setProjectColor(lay, "/c", "#123abc") };
  assert.deepEqual(P.customColors(lay), ["#123abc"]);
  assert.deepEqual(P.customColors({}), []);
});

test("custom colours also come from the spaces' colours, after the projects', once each", async () => {
  const P = await lib();
  const lay = { ...P.setProjectColor({}, "/a", "#123abc"), spaces: ["s\ta\tWork", "s\tb\tHome", "s\tc\tMore", "k\ta\t#654321", "k\tb\t#123ABC", "k\tc\t#ef5b5b"] };
  assert.deepEqual(P.customColors(lay), ["#123abc", "#654321"]);
  assert.deepEqual(P.customColors({ spaces: ["s\ta\tWork", "k\ta\t#654321"] }), ["#654321"]);
});

test("project colours: by folder (the longest match), by name, cleared with Default", async () => {
  const P = await lib();
  let lay = P.setProjectColor({}, "D:\\work\\proj\\", "#EF5B5B");
  lay = { ...lay, ...P.setProjectColor(lay, "/srv/projects/app", "#5b8def") };
  const map = P.colorMap(lay), projects = [{ name: "app", path: "/srv/projects/app" }];
  assert.equal(P.colorFor(map, projects, "d:/work/proj"), "#ef5b5b");
  assert.equal(P.colorFor(map, projects, "/srv/projects/app/src"), "#5b8def", "a folder inside the project");
  assert.equal(P.colorFor(map, projects, "/srv/projects/apple"), null, "a name that only starts the same is another folder");
  assert.equal(P.colorFor(map, projects, "app"), "#5b8def", "by project name");
  assert.equal(P.setProjectColor(lay, "/srv/projects/app", "nonsense").projectColors.length, 1, "a bad colour clears it");
  assert.deepEqual(P.setProjectColor({}, "", "#000000"), {});
});

test("project paths: Windows paths ignore case, Linux and macOS paths keep it", async () => {
  const P = await lib();
  assert.equal(P.normPath("D:\\Work\\Proj\\"), "d:/work/proj"); assert.equal(P.normPath("d:/WORK/proj"), "d:/work/proj");
  assert.equal(P.normPath("/srv/App/"), "/srv/App"); assert.notEqual(P.normPath("/srv/App"), P.normPath("/srv/app"));
  let lay = P.setProjectColor({}, "/srv/App", "#ef5b5b");
  assert.equal(P.colorFor(P.colorMap(lay), [], "/srv/app"), null, "another folder that differs only in case has no colour");
  assert.equal(P.colorFor(P.colorMap(lay), [], "/srv/App/src"), "#ef5b5b");
});

test("chatProject: a chat's project (by folder, or the one recorded for it) or null; chatDot paints quiet chats in the picked colour only", async () => {
  const saved = globalThis.document;
  globalThis.document = { createElement: () => { const a = {}; return { style: { setProperty: (k, v) => { a[k] = v; } }, _a: a, setAttribute(k, v) { a[k] = v; }, set className(v) { a.class = v; }, append() {}, appendChild() {} }; } };
  try {
    const PC = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "projColor.js")).href);
    const projects = [{ name: "app", path: "/srv/projects/app" }, { name: "site", path: "/srv/projects/site" }];
    PC.setProjectColors({ projectColors: ["/srv/projects/app=#123456"] }, projects);
    assert.deepEqual(PC.chatProject({ cwd: "/srv/projects/app/src" }), { name: "app", path: "/srv/projects/app", key: "/srv/projects/app" });
    assert.equal(PC.chatProject({ cwd: "/srv/other" }), null, "outside every project");
    assert.equal(PC.chatProject({ cwd: "/srv/projects/app", project: "site" }).name, "site", "a chat recorded under another project");
    const inApp = { cwd: "/srv/projects/app/src" }, inSite = { cwd: "/srv/projects/site" };
    for (const st of ["idle", "ready", "stopped"]) {
      const d = PC.chatDot(st, inApp), cls = d._a.class;
      assert.ok(/dot--(pfill|pout)/.test(cls), st + " is painted in the project colour");
      assert.equal(d._a["--pc"], "#123456");
      assert.ok(d._a.title.startsWith("app · "), "hover names the project");
    }
    for (const st of ["needs", "failed"]) assert.ok(!/dot--(pfill|pout)/.test(PC.chatDot(st, inApp)._a.class), st + " keeps its status colour");
    assert.ok(!/dot--(pfill|pout)/.test(PC.chatDot("idle", inSite)._a.class), "no colour picked: the plain dot");
    assert.ok(PC.chatDot("idle", inSite)._a.title.startsWith("site · "), "still names the project");
    // a Linked Server's row (loc set) takes the colour its Server gave, never a local one, even when a local project has its name
    const remote = (pcolor, project = "app") => ({ cwd: "~remote//srv/app", project, loc: { id: "a", name: "A", status: "connected", reach: true }, pcolor });
    const idle = PC.chatDot("idle", remote("#ef5b5b")), stopped = PC.chatDot("stopped", remote("#ef5b5b"));
    assert.ok(/dot--pfill/.test(idle._a.class) && idle._a["--pc"] === "#ef5b5b", "remote idle: filled in the Server's colour, not the local #123456");
    assert.ok(/dot--pout/.test(stopped._a.class) && stopped._a["--pc"] === "#ef5b5b", "remote stopped: outline");
    assert.ok(idle._a.title.startsWith("app · "), "hover names the Server's project");
    const none = PC.chatDot("idle", remote(null));
    assert.ok(!/dot--(pfill|pout)/.test(none._a.class) && none._a["--pc"] === undefined, "no Server colour: the plain dot, even though a local project has that name");
    assert.equal(PC.chatDot("running", remote(null))._a["--pc"], "var(--proj)", "running still gets its ring in the theme colour");
    assert.equal(PC.chatDot("running", remote("#ef5b5b"))._a["--pc"], "#ef5b5b");
    assert.equal(PC.chatDot("idle", { ...remote(null, ""), project: null })._a.title, "idle", "no project: nothing to name");
  } finally { if (saved === undefined) delete globalThis.document; else globalThis.document = saved; }
});
