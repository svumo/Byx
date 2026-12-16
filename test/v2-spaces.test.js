// Spaces (web/src/lib/spaces.js): local groups of chats, kept in sidebar.spaces as tab separated entries.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "spaces.js")).href);

test("writeSpaces then readSpaces gives the same spaces and chats", async () => {
  const S = await load();
  const state = { spaces: [{ id: "a", name: "Work" }, { id: "b", name: "Home" }], chatSpace: new Map([["t1", "a"], ["studio/t2", "b"]]) };
  const entries = S.writeSpaces(state);
  assert.deepEqual(entries, ["s\ta\tWork", "s\tb\tHome", "c\tt1\ta", "c\tstudio/t2\tb"]);
  assert.deepEqual(S.readSpaces(entries), state);
});

test("malformed entries and chats of unknown spaces are dropped when read", async () => {
  const S = await load();
  const got = S.readSpaces(["s\ta\tWork", "s\t\tNo id", "s\tb", "s\tc\t   ", "s\ta\tAgain", "x\ty\tz", "nonsense", 7, null, "c\tt1\tgone", "c\t\ta", "c\tt2", "c\tt3\ta"]);
  assert.deepEqual(got.spaces, [{ id: "a", name: "Work" }]);
  assert.deepEqual([...got.chatSpace], [["t3", "a"]]);
  assert.deepEqual(S.readSpaces(undefined), { spaces: [], chatSpace: new Map() });
});

test("a chat is in one space at most; \"\" takes it out", async () => {
  const S = await load();
  const x = S.addSpace([], "X"), y = S.addSpace(x.entries, "Y");
  assert.notEqual(x.id, y.id);
  let e = S.moveChat(y.entries, "t1", x.id);
  assert.equal(S.spaceOf(e, "t1"), x.id);
  e = S.moveChat(e, "t1", y.id);
  assert.equal(S.spaceOf(e, "t1"), y.id);
  assert.equal(e.filter((l) => l.startsWith("c\t")).length, 1);
  e = S.moveChat(e, "t1", "");
  assert.equal(S.spaceOf(e, "t1"), "");
  assert.equal(e.filter((l) => l.startsWith("c\t")).length, 0);
  assert.equal(S.spaceOf(S.moveChat(e, "t1", "nope"), "t1"), "", "an unknown space takes no chat");
});

test("deleting a space frees its chats and leaves everything else", async () => {
  const S = await load();
  const e = ["s\ta\tWork", "s\tb\tHome", "c\tt1\ta", "c\tt2\tb", "c\tstudio/t3\ta"];
  assert.deepEqual(S.deleteSpace(e, "a"), ["s\tb\tHome", "c\tt2\tb"]);
});

test("names are trimmed, lose tabs and newlines and stop at 40 characters; an empty name changes nothing", async () => {
  const S = await load();
  const a = S.addSpace([], "  Big\tclient\nwork  ");
  assert.equal(S.readSpaces(a.entries).spaces[0].name, "Big client work");
  const long = S.renameSpace(a.entries, a.id, "n".repeat(60));
  assert.equal(S.readSpaces(long).spaces[0].name, "n".repeat(S.SPACE_NAME_MAX));
  assert.equal(S.SPACE_NAME_MAX, 40);
  assert.deepEqual(S.renameSpace(a.entries, a.id, "   "), a.entries);
  assert.deepEqual(S.addSpace(a.entries, " \t "), { entries: a.entries, id: "" });
});

test("chatKey: this computer's chats by id, a Linked Server's chat by Server and chat id", async () => {
  const S = await load();
  assert.equal(S.chatKey({ id: "t1" }), "t1");
  assert.equal(S.chatKey({ id: "t5", loc: { id: "studio" } }), "studio/t5");
  assert.equal(S.chatKey({ id: "studio~t5", loc: { id: "studio" } }), "studio/t5", "the sidebar row's own id names its Server already");
});

test("inSpace narrows a mixed list; \"all\" and \"\" return everything", async () => {
  const S = await load();
  const list = [{ id: "t1", cwd: "/w/a" }, { id: "t2", cwd: "/w/b" }, { id: "t3", cwd: "" }, { id: "studio~t1", loc: { id: "studio" } }];
  const e = ["s\ta\tWork", "c\tt2\ta", "c\tt3\ta", "c\tstudio/t1\ta"];
  assert.deepEqual(S.inSpace(list, e, "a").map((s) => s.id), ["t2", "t3", "studio~t1"]);
  assert.deepEqual(S.inSpace(list, e, "all"), list);
  assert.deepEqual(S.inSpace(list, e, ""), list);
});

test("the saved list never passes the settings store's limit: the oldest placed chats go first", async () => {
  const S = await load();
  let e = S.addSpace([], "Work"); const id = e.id;
  const state = S.readSpaces(e.entries);
  for (let i = 0; i < 3100; i++) state.chatSpace.set("t" + i, id);
  const out = S.writeSpaces(state);
  assert.equal(out.length, 3000);
  assert.equal(S.spaceOf(out, "t3099"), id); assert.equal(S.spaceOf(out, "t0"), "");
  assert.equal(require("../v2/settings").validate({ sidebar: { spaces: out } }).ok, true);
});

test("spaces and Fleet's folders never mix: each reader ignores the other's entries", async () => {
  const S = await load();
  const T = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "fleetTree.js")).href);
  const fleet = T.writeTree([{ kind: "folder", id: "f1", parent: "", name: "Lab" }, { kind: "item", key: "srv:studio", parent: "f1" }]);
  const spaces = S.addSpace([], "Client").entries;
  assert.deepEqual(S.readSpaces(fleet), { spaces: [], chatSpace: new Map() }, "a Fleet folder is not a space");
  assert.deepEqual(T.readTree(spaces).filter((e) => e.kind === "folder"), [], "a space is not a Fleet folder");
});

test("the route keeps a space for New chat, and newChatHash builds the link", async () => {
  const G = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "group.js")).href);
  assert.equal(G.parseRoute("#/new?fresh=x&space=s1").space, "s1");
  assert.equal(G.parseRoute("#/new?project=%2Fw%2Fa&space=s1").project, "/w/a");
  assert.equal(G.parseRoute("#/new?fresh=x").space, undefined, "no space param, no space");
  assert.equal(G.routeHash(G.parseRoute("#/new?project=%2Fw%2Fa&space=s1")), "#/new?project=%2Fw%2Fa&space=s1", "a draft keeps its space");
  assert.equal(G.newChatHash("/w/a", { space: "s1" }), "#/new?project=%2Fw%2Fa&space=s1");
  assert.equal(G.newChatHash("/w/a"), "#/new?project=%2Fw%2Fa");
  assert.equal(G.newChatHash("", { space: "s 1", fresh: "k" }), "#/new?fresh=k&space=s%201");
  assert.equal(G.newChatHash("", { fresh: "k" }), "#/new?fresh=k");
  assert.equal(G.newChatHash("api", { on: "studio", space: "s1" }), "#/new?project=api&on=studio&space=s1", "a Linked Server's chat: its Server, its project name and its Space");
  assert.deepEqual(G.parseRoute(G.newChatHash("api", { on: "studio", space: "s1" })), { dest: "sessions", id: null, draft: true, project: "api", on: "studio", space: "s1" });
});

test("newChatHash keeps every platform's folder as it is: Windows drives and shares, and names with &, #, +, % or spaces", async () => {
  const G = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "group.js")).href);
  for (const dir of ["C:\\Users\\you\\R&D #1", "\\\\device-a\\share\\my app", "/home/you/50% a+b", "/Users/you/Projets/été"]) {
    const r = G.parseRoute(G.newChatHash(dir, { space: "s1" }));
    assert.equal(r.project, dir); assert.equal(r.space, "s1"); assert.equal(r.fresh, undefined);
    assert.deepEqual(G.parseRoute(G.routeHash(r)), r, "and once more through routeHash");
  }
});

test("a space's colour: set, lowercased, cleared with null; a bad hex or unknown space changes nothing", async () => {
  const S = await load();
  const a = S.addSpace([], "Work");
  let e = S.setSpaceColor(a.entries, a.id, "#ef5b5b");
  assert.equal(S.readSpaces(e).spaces[0].color, "#ef5b5b");
  assert.deepEqual(e, ["s\t" + a.id + "\tWork", "k\t" + a.id + "\t#ef5b5b"]);
  e = S.setSpaceColor(e, a.id, "#ABCDEF");
  assert.equal(S.readSpaces(e).spaces[0].color, "#abcdef");
  assert.equal(e.filter((l) => l.startsWith("k\t")).length, 1, "one colour per space");
  assert.deepEqual(S.setSpaceColor(e, a.id, "red"), e);
  assert.deepEqual(S.setSpaceColor(e, a.id, "#fff"), e);
  assert.deepEqual(S.setSpaceColor(e, "nope", "#ef5b5b"), e);
  e = S.setSpaceColor(e, a.id, null);
  assert.equal(S.readSpaces(e).spaces[0].color, undefined);
  assert.deepEqual(e, ["s\t" + a.id + "\tWork"]);
});

test("a colour entry that is bad is ignored when read; the last good one wins; old data reads as before", async () => {
  const S = await load();
  const got = S.readSpaces(["s\ta\tWork", "k\ta\tnot a colour", "k\tgone\t#ef5b5b", "k\ta", "k\ta\t#112233\textra", "k\ta\t#112233", "k\ta\t#ABCDEF", "s\tb\tHome"]);
  assert.deepEqual(got.spaces, [{ id: "a", name: "Work", color: "#abcdef" }, { id: "b", name: "Home" }]);
  const old = ["s\ta\tWork", "s\tb\tHome", "c\tt1\ta"];
  assert.deepEqual(S.writeSpaces(S.readSpaces(old)), old);
  assert.deepEqual(S.readSpaces(old).spaces, [{ id: "a", name: "Work" }, { id: "b", name: "Home" }]);
});

test("renaming a space keeps its colour; deleting it drops the colour", async () => {
  const S = await load();
  const e = ["s\ta\tWork", "s\tb\tHome", "k\ta\t#ef5b5b", "k\tb\t#5b8def", "c\tt1\ta"];
  const r = S.renameSpace(e, "a", "Client");
  assert.deepEqual(S.readSpaces(r).spaces[0], { id: "a", name: "Client", color: "#ef5b5b" });
  assert.deepEqual(S.deleteSpace(e, "a"), ["s\tb\tHome", "k\tb\t#5b8def"]);
  assert.equal(S.readSpaces(S.addSpace([], "New").entries).spaces[0].color, undefined, "a new space has none");
});

test("the limit keeps every space and colour and drops the oldest placed chats", async () => {
  const S = await load();
  const state = { spaces: [], chatSpace: new Map() };
  for (let i = 0; i < 5; i++) state.spaces.push({ id: "s" + i, name: "S" + i, color: "#ef5b5b" });
  for (let i = 0; i < 3100; i++) state.chatSpace.set("t" + i, "s0");
  const out = S.writeSpaces(state);
  assert.equal(out.length, 3000);
  assert.equal(out.filter((l) => l.startsWith("s\t")).length, 5);
  assert.equal(out.filter((l) => l.startsWith("k\t")).length, 5);
  assert.deepEqual(out.slice(0, 10).map((l) => l[0]), ["s", "s", "s", "s", "s", "k", "k", "k", "k", "k"], "heads, then colours, then chats");
  assert.equal(S.spaceOf(out, "t3099"), "s0"); assert.equal(S.spaceOf(out, "t0"), "");
  assert.equal(require("../v2/settings").validate({ sidebar: { spaces: out } }).ok, true);
});
