"use strict";
// Fleet's machine tree (web/src/lib/fleetTree.js): one tree of nested folders holding This computer, SSH hosts, Linked Servers and the hosts each Server
// reaches; any machine moves into any folder or beside any node; a Server holds its hosts until they move; deleting a folder moves what it held up a level;
// the layout is a flat list of short strings the settings store accepts (v2/settings.js sidebar.machineTree); the old sidebar folders carry over. Neutral names only.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "fleetTree.js")).href);

const MACHINES = [{ key: "home" }, { key: "ssh:build-box" }, { key: "ssh:lab-a" }, { key: "srv:studio" }, { key: "srv:studio/ssh:pi" }, { key: "srv:studio/ssh:nas" }];
const shape = (nodes) => nodes.map((n) => (n.kind === "folder" ? { f: n.name, c: shape(n.children) } : n.children.length ? { m: n.key, c: shape(n.children) } : n.key));

test("no layout: the natural order, a Server's hosts under it", async () => {
  const T = await lib();
  assert.deepEqual(shape(T.buildTree(MACHINES, [])), ["home", "ssh:build-box", "ssh:lab-a", { m: "srv:studio", c: ["srv:studio/ssh:pi", "srv:studio/ssh:nas"] }]);
});

test("folders nest; any machine moves into any folder or beside any node; the layout round-trips through its strings", async () => {
  const T = await lib();
  let e = []; let r = T.addFolder(MACHINES, e, "Lab"); e = r.entries; const lab = r.id;
  r = T.addFolder(MACHINES, e, "Inner", lab); e = r.entries; const inner = r.id;
  e = T.moveNode(MACHINES, e, "srv:studio/ssh:pi", { into: "f:" + inner });
  e = T.moveNode(MACHINES, e, "ssh:lab-a", { into: "f:" + lab });
  e = T.moveNode(MACHINES, e, "srv:studio", { into: "f:" + lab });
  e = T.moveNode(MACHINES, e, "home", { beside: "f:" + lab, after: true });
  const want = ["ssh:build-box", { f: "Lab", c: [{ f: "Inner", c: ["srv:studio/ssh:pi"] }, "ssh:lab-a", { m: "srv:studio", c: ["srv:studio/ssh:nas"] }] }, "home"];
  assert.deepEqual(shape(T.buildTree(MACHINES, e)), want);
  const back = T.readTree(T.writeTree(e));
  assert.deepEqual(shape(T.buildTree(MACHINES, back)), want, "the same tree after the strings");
  assert.ok(T.writeTree(e).every((s) => typeof s === "string" && s.length <= 300));
  const labNode = T.buildTree(MACHINES, e).find((n) => n.kind === "folder");
  assert.deepEqual(T.keysUnder(labNode).sort(), ["srv:studio", "srv:studio/ssh:nas", "srv:studio/ssh:pi", "ssh:lab-a"]);
});

test("refused moves leave the layout as it was: into itself or its own subtree, a Server into a Server, into a plain machine", async () => {
  const T = await lib();
  let r = T.addFolder(MACHINES, [], "A"); let e = r.entries; const a = r.id;
  r = T.addFolder(MACHINES, e, "B", a); e = r.entries; const b = r.id;
  assert.deepEqual(T.moveNode(MACHINES, e, "f:" + a, { into: "f:" + b }), e, "a folder into its own child");
  assert.deepEqual(T.moveNode(MACHINES, e, "f:" + a, { into: "f:" + a }), e);
  const two = [...MACHINES, { key: "srv:other" }];
  assert.deepEqual(T.moveNode(two, e, "srv:other", { into: "srv:studio" }), e, "a Server never goes into a Server");
  assert.deepEqual(T.moveNode(MACHINES, e, "home", { into: "ssh:lab-a" }), e, "a plain machine holds nothing");
});

test("delete a folder: what it held moves up a level into its place; rename; a gone machine keeps its place for when it comes back", async () => {
  const T = await lib();
  let r = T.addFolder(MACHINES, [], "Outer"); let e = r.entries; const o = r.id;
  r = T.addFolder(MACHINES, e, "Inner", o); e = r.entries; const i = r.id;
  e = T.moveNode(MACHINES, e, "ssh:lab-a", { into: "f:" + i });
  e = T.deleteFolder(MACHINES, e, i);
  assert.deepEqual(shape(T.buildTree(MACHINES, e)).find((n) => n.f === "Outer"), { f: "Outer", c: ["ssh:lab-a"] });
  e = T.renameFolder(e, o, "Racks");
  assert.ok(shape(T.buildTree(MACHINES, e)).some((n) => n.f === "Racks"));
  const fewer = MACHINES.filter((m) => m.key !== "ssh:lab-a");
  const moved = T.moveNode(fewer, e, "home", { into: "f:" + o });
  assert.deepEqual(shape(T.buildTree(MACHINES, moved)).find((n) => n.f === "Racks"), { f: "Racks", c: ["home", "ssh:lab-a"] }, "lab-a is back where it was");
});

test("the old sidebar folders (serverFolders, serverIn, serverOrder) carry over", async () => {
  const T = await lib();
  const e = T.fromOldFolders({ serverFolders: ["Proxmox", "LAN"], serverIn: ["lab-a=Proxmox"], serverOrder: ["@f=Proxmox", "@home", "build-box", "@f=LAN"] });
  assert.deepEqual(shape(T.buildTree(MACHINES, e)), [{ f: "Proxmox", c: ["ssh:lab-a"] }, "home", "ssh:build-box", { f: "LAN", c: [] }, { m: "srv:studio", c: ["srv:studio/ssh:pi", "srv:studio/ssh:nas"] }]);
});

test("the settings store accepts the layout under sidebar.machineTree", () => {
  const settings = require("../v2/settings");
  const r = settings.validate({ sidebar: { machineTree: ["f\tf1\t\tLab", "i\thome\tf1"] } });
  assert.equal(r.ok, true, JSON.stringify(r));
  const shared = settings.validate({ sidebar: { fleetTree: ["f\tf1\t\tLab", "i\t@me1/home\tf1"] } });
  assert.equal(shared.ok, true, "and the copy the linked desktops share, under sidebar.fleetTree: " + JSON.stringify(shared));
});

test("every folder menu is opened with its folder: the ... button and the keyboard as well as right-click", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "web", "src", "ui", "fleetTree.js"), "utf8");
  const calls = [...src.matchAll(/folderMenu\(([^()]*)\)/g)].map((m) => m[1]).filter((a) => !/^anchor\b/.test(a));
  assert.ok(calls.length >= 3, "the folder menu is opened from right-click, the ... button and the keyboard");
  for (const a of calls) assert.ok(a.split(",").length >= 2, "folderMenu(" + a + ") passes the folder");
});

test("the copy shared through a Linked Server tags this device's own machines and leaves other devices' entries alone", async () => {
  const { toShared, fromShared, readTree, writeTree } = await lib();
  const mine = readTree(["f\tA\t\tLAN", "i\thome\tA", "i\tssh:box\tA", "n\tssh:box\tBox", "h\tssh:old", "i\tsrv:s1\tA"]);
  const shared = writeTree(toShared(mine, "me1"));
  assert.ok(shared.includes("i\t@me1/home\tA") && shared.includes("i\t@me1/ssh:box\tA") && shared.includes("n\t@me1/ssh:box\tBox") && shared.includes("h\t@me1/ssh:old"));
  assert.ok(shared.includes("i\tsrv:s1\tA"), "a Linked Server's key means the same on every device");
  assert.deepEqual(fromShared(readTree(shared), "me1"), mine, "this device reads its own back");
  const other = fromShared(readTree(shared), "you2");
  assert.ok(!other.some((e) => e.kind !== "folder" && (e.key === "home" || e.key.startsWith("ssh:"))), "another device does not take this one's machines for its own");
  assert.deepEqual(toShared(other, "you2"), readTree(shared), "and writes them back untouched");
});

test("machines that are gone keep their place up to GONE_MAX, so the list stays under the settings store's 500 strings", async () => {
  const { moveNode, GONE_MAX, readTree, writeTree } = await lib();
  const gone = []; for (let i = 0; i < GONE_MAX + 80; i++) gone.push("i\tssh:old" + i + "\t", "n\tssh:old" + i + "\tOld " + i);
  const machines = [{ key: "home" }, { key: "ssh:a" }];
  const out = writeTree(moveNode(machines, readTree(["f\tF\t\tLab", ...gone]), "ssh:a", { into: "f:F" }));
  assert.ok(out.length < 500, "saved list has " + out.length + " strings");
  assert.ok(out.includes("i\tssh:old" + (GONE_MAX + 79) + "\t"), "the newest gone machines are kept");
  assert.ok(!out.includes("i\tssh:old0\t"), "the oldest are let go");
});

test("a refused save to the Server leaves this login's copy in charge, and Ctrl+Alt+B leaves AltGr typing alone", () => {
  const fs = require("node:fs"), p = require("node:path");
  const view = fs.readFileSync(p.join(__dirname, "..", "web", "src", "ui", "fleetTree.js"), "utf8");
  assert.match(view, /\.then\(\(ok\) => \{ srvRefused = !ok; \}\)/, "the save's answer is kept");
  assert.match(view, /if \(srv && srv\.tree && !srvRefused\)/, "and the Server's copy is not read over this login's after a refusal");
  const app = fs.readFileSync(p.join(__dirname, "..", "web", "src", "app.js"), "utf8");
  assert.match(app, /getModifierState\("AltGraph"\) && e\.key\.length === 1 && !\/\^b\$\/i\.test\(e\.key\)/, "AltGr with a typed character is not the shortcut");
});
