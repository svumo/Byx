// v2 attach model: closest scope wins, exclusion, partial parents, change notes, preamble, and the on-disk store.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const A = require("../v2/attachments");

const D = (o) => A.sanitize(o);
const row = (r, type, id) => r.find((x) => x.type === type && x.id === id);

test("closest scope wins: chat beats project beats everywhere, and the view decides ticked vs inherited", () => {
  const d = D({
    everywhere: [{ type: "skill", id: "ui-check", mode: "on" }, { type: "skill", id: "graphify", mode: "on" }],
    "project:pi-web": [{ type: "skill", id: "graphify", mode: "off" }, { type: "workflow", id: "intake", mode: "on" }],
    "chat:C1": [{ type: "skill", id: "graphify", mode: "on" }, { type: "memory", id: "notes", mode: "on" }],
  });
  const chat = A.resolve(d, { project: "pi-web", chats: ["C1"] });
  assert.deepEqual(row(chat, "skill", "graphify"), { type: "skill", id: "graphify", state: "ticked", source: "chat:C1" }, "chat turns the project's exclusion back on");
  assert.equal(row(chat, "skill", "ui-check").state, "inherited");
  assert.equal(row(chat, "skill", "ui-check").source, "everywhere");
  assert.equal(row(chat, "workflow", "intake").state, "inherited");
  assert.equal(row(chat, "memory", "notes").state, "ticked");
  const proj = A.resolve(d, { project: "pi-web" });
  assert.equal(row(proj, "skill", "graphify").state, "excluded", "seen from the project the exclusion is the closest entry");
  assert.equal(row(proj, "workflow", "intake").state, "ticked", "on at the viewed level");
  assert.equal(row(proj, "memory", "notes"), undefined, "a chat's own items do not show on the project");
  const all = A.resolve(d, {});
  assert.equal(row(all, "skill", "graphify").state, "ticked");
  assert.equal(row(all, "workflow", "intake"), undefined);
});

test("a chat can exclude something inherited, and an exclusion at a broader scope is reported as excluded", () => {
  const d = D({ everywhere: [{ type: "skill", id: "s", mode: "on" }], "chat:C": [{ type: "skill", id: "s", mode: "off" }] });
  assert.equal(row(A.resolve(d, { chats: ["C"] }), "skill", "s").state, "excluded");
  assert.equal(row(A.resolve(d, { chats: ["OTHER"] }), "skill", "s").state, "inherited");
  assert.equal(A.effectiveSet(d, { chats: ["C"] }).size, 0);
  assert.equal(A.effectiveSet(d, { chats: ["OTHER"] }).size, 1);
});

test("a chat's aliases (session file, then live id): the first alias with an entry wins", () => {
  const d = D({ "chat:/f/a.jsonl": [{ type: "skill", id: "s", mode: "off" }], "chat:7": [{ type: "skill", id: "s", mode: "on" }] });
  assert.equal(row(A.resolve(d, { chats: ["/f/a.jsonl", "7"] }), "skill", "s").state, "excluded");
  assert.equal(row(A.resolve(d, { chats: ["7"] }), "skill", "s").state, "ticked");
});

test("summarize: partial when only some child scopes have it on; all children on counts as ticked from children", () => {
  const d = D({
    "project:a": [{ type: "skill", id: "s", mode: "on" }],
    "project:b": [{ type: "skill", id: "s", mode: "off" }],
    "project:c": [{ type: "skill", id: "t", mode: "on" }, { type: "skill", id: "s", mode: "on" }],
  });
  const kids = ["project:a", "project:b", "project:c"];
  const s = A.summarize(d, "everywhere", { children: kids });
  assert.deepEqual(row(s, "skill", "s"), { type: "skill", id: "s", state: "partial", source: "everywhere", children: { on: 2, total: 3 } });
  assert.equal(row(s, "skill", "t").state, "partial");
  const all = A.summarize(D({ "project:a": [{ type: "skill", id: "s", mode: "on" }], "project:b": [{ type: "skill", id: "s", mode: "on" }] }), "everywhere");
  assert.equal(row(all, "skill", "s").state, "ticked"); assert.equal(row(all, "skill", "s").source, "children");
  const own = A.summarize(D({ everywhere: [{ type: "skill", id: "s", mode: "on" }], "project:a": [{ type: "skill", id: "s", mode: "off" }] }), "everywhere", { children: ["project:a"] });
  assert.equal(row(own, "skill", "s").state, "ticked", "the scope's own entry beats what its children say");
  const inh = A.summarize(D({ everywhere: [{ type: "skill", id: "s", mode: "on" }] }), "project:a");
  assert.equal(row(inh, "skill", "s").state, "inherited");
  assert.deepEqual(A.summarize(D({}), "nonsense"), []);
});

test("diffNotes words the change the way the agent will read it, and caps long lists", () => {
  const b = new Set(["memory\0notes"]), a = new Set(["skill\0ui-check", "workflow\0intake"]);
  const r = A.diffNotes(b, a);
  assert.equal(r.text, "Attached skill ui-check; attached workflow intake; detached memory notes");
  assert.deepEqual(r.changes.map((c) => c.op), ["attach", "attach", "detach"]);
  assert.equal(A.diffNotes(a, a).text, "");
  const many = new Set(Array.from({ length: 12 }, (_, i) => "skill\0s" + i));
  assert.match(A.diffNotes(new Set(), many).text, /and 4 more$/);
});

test("preamble lists what is on, uses display names, and is empty when nothing is attached", () => {
  const d = D({ everywhere: [{ type: "skill", id: "ui-check", mode: "on" }, { type: "skill", id: "x", mode: "off" }], "project:p": [{ type: "workflow", id: "wf1", mode: "on" }] });
  const text = A.preamble(A.resolve(d, { project: "p" }), { "workflow\0wf1": "Intake, plan, implement" });
  assert.match(text, /^\[pi-web\] Attached to this chat\./); assert.match(text, /skills: ui-check/); assert.match(text, /workflows: Intake, plan, implement/); assert.doesNotMatch(text, /\bx\b/);
  assert.equal(A.preamble([]), "");
  assert.equal(A.preamble(A.resolve(D({ everywhere: [{ type: "skill", id: "x", mode: "off" }] }), {})), "");
});

test("sanitize drops anything malformed and cannot be tricked into prototype keys", () => {
  const d = D(JSON.parse('{"__proto__":[{"type":"skill","id":"a","mode":"on"}],"nonsense":[{"type":"skill","id":"a","mode":"on"}],"everywhere":[{"type":"skill","id":"a","mode":"on"},{"type":"skill","id":"a","mode":"off"},{"type":"x","id":"a","mode":"on"},{"type":"skill","id":"","mode":"on"},{"type":"skill","id":"b","mode":"maybe"},null,{"type":"skill","id":"b\\u0001","mode":"on"}]}'));
  assert.deepEqual(Object.keys(d), ["everywhere"]);
  assert.deepEqual(d.everywhere, [{ type: "skill", id: "a", mode: "on" }], "first entry kept, duplicates and bad rows dropped");
  assert.equal({}.polluted, undefined);
});

test("store: set/remove/replace, atomic file, before/after clones, rename of a chat scope, bad input rejected", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "att-")), file = path.join(dir, "sub", "attachments.json");
  try {
    const s = A.createStore({ file });
    assert.deepEqual(s.get(), {});
    const r1 = s.setItem("everywhere", "skill", "ui-check", "on");
    assert.deepEqual(r1.before, {}); assert.equal(r1.after.everywhere.length, 1);
    s.setItem("chat:7", "skill", "ui-check", "off");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { everywhere: [{ type: "skill", id: "ui-check", mode: "on" }], "chat:7": [{ type: "skill", id: "ui-check", mode: "off" }] });
    assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp")).length, 0, "no temp file left behind");
    s.renameScope("chat:7", "chat:/x/a.jsonl");
    assert.deepEqual(Object.keys(s.get()).sort(), ["chat:/x/a.jsonl", "everywhere"]);
    s.setItem("everywhere", "skill", "ui-check", null);
    assert.equal(s.get().everywhere, undefined, "removing the last entry removes the scope");
    s.replaceScope("project:p", [{ type: "workflow", id: "w", mode: "on" }, { type: "workflow", id: "w", mode: "on" }]);
    assert.equal(s.get()["project:p"].length, 1);
    assert.throws(() => s.setItem("bogus", "skill", "a", "on"), /bad scope/);
    assert.throws(() => s.setItem("everywhere", "nope", "a", "on"), /bad type/);
    assert.throws(() => s.setItem("everywhere", "skill", "", "on"), /bad id/);
    assert.throws(() => s.setItem("everywhere", "skill", "a", "maybe"), /bad mode/);
    assert.throws(() => s.replaceScope("everywhere", [{ type: "skill" }]), /bad item/);
    const again = A.createStore({ file });                                      // a new store reads what the first wrote
    assert.equal(again.get()["project:p"].length, 1);
    fs.writeFileSync(file, "{not json"); assert.deepEqual(A.createStore({ file, log: () => {} }).get(), {}, "a corrupt file starts empty instead of crashing");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
