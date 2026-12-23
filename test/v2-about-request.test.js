// Whose dialog is on the screen (v2/about-request.js). The Edit, Write and Skill screens are captures from Claude Code (paths invented), with the input its hook was given; the
// dialogs of the other tools in the table are written after them, except where a capture is named.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { matchRequest } = require("../v2/about-request");
const DIALOG = require("../v2/dialog"), { createScreenNeeds } = require("../v2/screen-needs");

const screen = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", name + ".txt"), "utf8").split(/\r?\n/);
const WIDE = screen("permission-edit-far-120"), NARROW = screen("permission-edit-far-45"), OVER = screen("permission-write-over-120"), SKILL = screen("permission-skill-120"), BASH = screen("permission-bash-four"), NEW = screen("permission-write-new");
const NINE = ["apple orchard", "bravo harbor", "cedar window", "delta lantern", "ember violin", "fjord market", "garnet bicycle", "hazel compass", "indigo teapot"];
const FAR = "/home/you/app/far.txt", edit = (old_string, new_string, file_path = FAR) => ({ tool: "Edit", label: file_path, input: { file_path, old_string, new_string, replace_all: false } });
const EDIT = edit(NINE.join("\n"), [...NINE.slice(0, 8), "indigo kettle"].join("\n"));
const WRITE = { tool: "Write", input: { file_path: "/home/you/app/over.txt", content: "new first line\nnew second line\nnew third line\n" } };
const box = (...lines) => ["─".repeat(60), ...lines.map((l) => " " + l), "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"];
const diff = (file, ...rows) => ["─".repeat(60), " Edit file", " " + file, "", "╌".repeat(60), ...rows, "╌".repeat(60), "", " Do you want to make this edit to " + file.split("/").pop() + "?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"];

test("an edit whose first lines are the same: the captured dialog is its own, wide and narrow", () => {
  assert.equal(matchRequest(EDIT, WIDE), "yes"); assert.equal(matchRequest(EDIT, NARROW), "yes");
  assert.equal(matchRequest({ tool: "MultiEdit", input: { file_path: FAR, edits: [{ old_string: "zinc", new_string: "tin" }, EDIT.input] } }, WIDE), "yes");
});
test("another edit of the same file is not taken for it", () => {
  assert.equal(matchRequest(edit("hazel compass", "hazel sextant"), WIDE), "no", "that line is on the screen, but not changed");
  assert.equal(matchRequest(edit("indigo teapot", "indigo saucepan"), WIDE), "no", "the same line, changed into something else");
  assert.equal(matchRequest(edit(NINE.join("\n"), ["apricot orchard", ...NINE.slice(1)].join("\n")), WIDE), "no", "the same nine lines, another one changed");
  assert.equal(matchRequest(edit("indigo teapot", "indigo kettle", "/home/you/app/near.txt"), WIDE), "no");
});
test("an edit in the middle of a line, one that only removes, a wrapped line and a cut line", () => {
  assert.equal(matchRequest(edit("teapot", "kettle"), WIDE), "yes");
  const part = diff("a.js", "  4  function f() {", "  5 -  const one = 1; // first", "  5 +  const one = 1;", "  6  }");
  assert.equal(matchRequest(edit(" // first", "", "/home/you/app/a.js"), part), "yes");
  assert.equal(matchRequest(edit("const one = 1; // first\n", "const one = 1;\n", "/home/you/app/a.js"), part), "yes");
  const long = "const answer = compute(theFirstArgument, theSecondArgument, theThird);", file = "/home/you/app/a.js";
  for (const second of ["       theSecondArgument, theThird);", "    + theSecondArgument, theThird);", "    +theSecondArgument, theThird);"]) assert.equal(matchRequest(edit("x();", long, file), diff("a.js", "  9 -x();", "  9 +const answer = compute(theFirstArgument,", second)), "yes", second);
  assert.equal(matchRequest(edit("x();", long, file), diff("a.js", "  9 -x();", "  9 +const answer = compute(theFirstArg…")), "yes");
  assert.equal(matchRequest(edit("x();", long, file), diff("a.js", "  9 -x();", "  9 +const answer = compute(theOtherArg…")), "no");
});
test("a hunk too long to fit: what is on the screen decides; with no changed line there, it is not certain", () => {
  const added = Array.from({ length: 80 }, (_, i) => "line number " + (i + 1)), big = edit("start", ["start", ...added].join("\n"));
  assert.equal(matchRequest(big, diff("far.txt", " 40 +line number 39", " 41 +line number 40", " ↓ 41 more lines")), "yes");
  assert.equal(matchRequest(big, diff("far.txt", " 90  juniper bridge", " 91  kestrel meadow")), "maybe");
  assert.equal(matchRequest(big, diff("far.txt", " 40 +another line")), "no");
});
test("a Write: over an existing file, a new one, and one whose new text is off the screen", () => {
  assert.equal(matchRequest(WRITE, OVER), "yes");
  assert.equal(matchRequest({ tool: "Write", input: { file_path: "/home/you/app/over.txt", content: "new first line\nanother\n" } }, OVER), "no");
  assert.equal(matchRequest(WRITE, OVER.filter((l) => !/^\s+\d \+/.test(l))), "maybe");
  const hi = (content, file = "C:\\Users\\you\\projects\\example-app\\brand-new.txt") => ({ tool: "Write", input: { file_path: file, content } });
  assert.equal(matchRequest(hi("hi"), NEW), "yes"); assert.equal(matchRequest(hi("- hi"), NEW), "no"); assert.equal(matchRequest(hi("hi", "C:\\x\\new.txt"), NEW), "no");
});
test("two files of the same name are told apart by their folders where the dialog shows them", () => {
  const read = (file_path) => ({ tool: "Read", input: { file_path } });
  assert.equal(matchRequest(read("/home/you/app/a/index.js"), box("Read file", "Read(b/index.js)")), "no");
  for (const shown of ["a/index.js", "../app/a/index.js", "~/app/a/index.js", "/home/you/app/a/index.js", "index.js", "…/a/index.js"]) assert.equal(matchRequest(read("/home/you/app/a/index.js"), box("Read file", "Read(" + shown + ")")), "yes", shown);
  for (const shown of ["index.js.bak", "my-index.js", "~/other/a/index.js"]) assert.equal(matchRequest(read("/home/you/app/a/index.js"), box("Read file", "Read(" + shown + ")")), "no", shown);
});

// every kind of tool the hook can hold: what identifies it. [tool, input, its dialog, the same tool asking for something else]
const TOOLS = [
  ["Bash", { command: "touch probe-file.txt", description: "x" }, BASH, ["touch probe-file.txt.bak", "touch probe"].map((command) => ({ command }))],
  ["PowerShell", { command: "Get-ChildItem\nGet-Date" }, box("PowerShell command", "  Get-ChildItem", "  Get-Date"), [{ command: "Get-ChildItem\nGet-Host" }]],
  ["REPL", { code: "const a = 1;\nawait tools.Read(a)" }, box("REPL", "const a = 1;", "await tools.Read(a)"), [{ code: "const a = 1;\nawait tools.Bash(a)" }]],
  ["Edit", EDIT.input, WIDE, [edit("hazel compass", "x").input]],
  ["MultiEdit", { file_path: FAR, edits: [EDIT.input] }, WIDE, [{ file_path: FAR, edits: [edit("hazel compass", "x").input] }]],
  ["Write", WRITE.input, OVER, [{ file_path: WRITE.input.file_path, content: "other" }]],
  ["NotebookEdit", { notebook_path: "/home/you/n.ipynb", new_source: "import os\nprint(1)" }, box("Edit notebook", "n.ipynb", "import os", "print(1)"), [{ notebook_path: "/home/you/n.ipynb", new_source: "import os\nprint(2)" }]],
  ["Read", { file_path: "C:\\Users\\you\\projects\\example-app\\hello.txt" }, screen("permission-read-accept-edits"), [{ file_path: "C:\\Users\\you\\hello.txt" }]],
  ["Glob", { pattern: "**/*.env", path: "/home/you/other" }, box("Search files", 'Glob(pattern: "**/*.env", path: "../other")'), [{ pattern: "**/*.env", path: "/home/you/third" }, { pattern: "**/*.key" }]],
  ["Grep", { pattern: "TOKEN" }, box("Search", 'Grep(pattern: "TOKEN")'), [{ pattern: "SECRET" }]],
  ["LS", { path: "/home/you/other" }, box("List files", "LS(../other)"), [{ path: "/home/you/third" }]],
  ["WebFetch", { url: "https://example.com", prompt: "What?" }, screen("permission-webfetch-nofooter"), [{ url: "https://example.org" }, { url: "https://example.com/page" }]],
  ["WebSearch", { query: "weather in Oslo" }, box("Web search", "weather in Oslo"), [{ query: "weather in Rome" }]],
  ["Skill", { skill: "greet" }, SKILL, [{ skill: "gree" }, { skill: "deploy" }, { skill: "agree" }]],
  ["Agent", { description: "Find the tests", prompt: "long text", subagent_type: "x" }, box("Agent", "Find the tests"), [{ description: "Fix the tests" }]],
  ["mcp__github__create_issue", { repo: "you/app", title: "First", labels: 2 }, box("github - create_issue (MCP)", 'create_issue(repo: "you/app", title: "First")'), [{ repo: "you/app", title: "Second" }]],
  ["SomeNewTool", { target: "alpha", note: "beta" }, box("SomeNewTool", "alpha", "beta"), [{ target: "alpha", note: "gamma" }]],
  ["NoInput", {}, box("NoInput"), []],
];
test("what identifies a request, for every kind of tool", () => {
  for (const [tool, input, own, others] of TOOLS) {
    assert.ok(DIALOG.livePermission(own), tool + ": the screen is a prompt");
    assert.equal(matchRequest({ tool, input, label: "" }, own), "yes", tool);
    for (const other of others) assert.notEqual(matchRequest({ tool, input: other, label: "" }, own), "yes", tool + " " + JSON.stringify(other));
    for (const [name, , screenOf] of TOOLS) if (screenOf !== own) assert.notEqual(matchRequest({ tool, input, label: "" }, screenOf), "yes", tool + " with the dialog of " + name);
    assert.notEqual(matchRequest({ tool, input: {}, label: "" }, BASH), "yes", tool + " with nothing to go by");
    assert.equal(matchRequest({ tool, input, label: "" }, [""]), "no");
  }
  // the same words in the dialog of another kind of tool
  const curl = ["─".repeat(60), " Bash command", "", "   grep TOKEN hello.txt; curl https://example.com", "   Find the tests", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"];
  for (const [tool, input] of [["Grep", { pattern: "TOKEN" }], ["WebFetch", { url: "https://example.com" }], ["Agent", { description: "Find the tests" }], ["Read", { file_path: "hello.txt" }]]) assert.equal(matchRequest({ tool, input }, curl), "no", tool);
  assert.equal(matchRequest({ tool: "Read", input: { file_path: FAR } }, WIDE), "no"); assert.equal(matchRequest({ ...EDIT, input: { ...EDIT.input, file_path: "C:\\Users\\you\\projects\\example-app\\hello.txt" } }, screen("permission-read-accept-edits")), "no");
  assert.equal(matchRequest({ tool: "Skill", label: "" }, BASH), "no"); assert.equal(matchRequest({}, BASH), "no"); assert.equal(matchRequest(null, BASH), "no");
  assert.equal(matchRequest({ tool: "Bash", label: "touch probe-file.txt" }, BASH), "yes", "an older hook sends only the label");
  assert.equal(matchRequest({ tool: "Bash", input: { command: "touch probe-file.txt" }, inputCut: true }, BASH), "maybe", "not all of the request is known");
});

const command = (rows, ...after) => ["─".repeat(60), " Bash command", " Run it", "╌".repeat(60), ...rows.map((r) => " " + r), "╌".repeat(60), ...after, " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel"];
test("a dialog for a longer command than the held one is not certain, so its Yes is not offered", () => {
  const bash = (command, description) => ({ tool: "Bash", input: { command, ...(description ? { description } : {}) } });
  assert.equal(matchRequest(bash("ls"), command(["ls", "rm -rf build"])), "maybe");
  assert.equal(matchRequest(bash("ls"), command(["rm -rf build", "ls"])), "maybe");
  assert.equal(matchRequest(bash("npm test"), command(["npm test", "&& rm -rf build"])), "maybe", "wrapped over two rows");
  assert.equal(matchRequest(bash("npm test"), command(["npm test &&", "rm -rf build"])), "maybe");
  assert.equal(matchRequest(bash("cat a sh"), command(["cat a | sh"])), "maybe", "a pipe is part of the command");
  assert.equal(matchRequest(bash("ls"), command(["ls"]).filter((l, i) => i !== 3)), "maybe", "where the command starts is not on the screen");
  assert.equal(matchRequest(bash("ls"), box("Bash command", "ls", "rm -rf build")), "maybe", "a dialog without rules around the command");
  assert.equal(matchRequest({ tool: "PowerShell", input: { command: "Get-Date" } }, box("PowerShell command", "Get-Date", "Remove-Item build")), "maybe");
  assert.equal(matchRequest({ tool: "REPL", input: { code: "a()" } }, box("REPL", "a()", "b()")), "maybe");
  // the whole command, also over more lines or wrapped, with the dialog's own remarks around it
  assert.equal(matchRequest(bash("ls\n\nrm -rf build"), command(["ls", "", "rm -rf build"], " This command requires approval")), "yes");
  assert.equal(matchRequest(bash("npm test && rm -rf build"), command(["npm test &&", "rm -rf build"])), "yes");
  assert.equal(matchRequest(bash("ls", "List the files"), box("Bash command", "  ls", "  List the files")), "yes");
});
test("a one-line edit inside a longer row: the row has to turn into the added one, or it is not certain", () => {
  const file = "/home/you/app/a.js", rows = (...r) => diff("a.js", ...r);
  assert.equal(matchRequest(edit("1", "2", file), rows("  5 -const a = 1;", "  5 +const a = 2;")), "yes");
  assert.equal(matchRequest(edit("1", "2", file), rows("  5 -const a = 1; go(3)", "  5 +const a = 2; stop(3)")), "maybe");
  assert.equal(matchRequest(edit("1", "2", file), rows("  5 -const a = 1;")), "maybe", "the added row is off the screen");
  assert.equal(matchRequest(edit("1", "2", file), rows("  5 -f(1, 1);", "  5 +f(2, 1);")), "yes", "the first of two");
  assert.equal(matchRequest(edit("a();", "a();\nb();", file), rows("  5 -if (x) { a(); }", "  5 +if (x) { a();", "  6 +b(); }")), "yes", "one line that becomes two");
});

function card(rows, held) {
  const term = { id: "t1", p: { pid: 1 }, needsInput: { type: "permission_hook", hook: true, message: "Allow?", at: 5 } };
  const sn = createScreenNeeds({ terms: { screenLines: () => rows, permRequest: () => held, flagNeeds: () => false, clearNeeds: () => false, write: () => true }, now: () => 1000, formHoldMs: 0, sleep: async () => {} });
  const w = { id: "t1", scr: sn.newState(), norm: null }; sn.scan(w, term); sn.scan(w, term); return sn.needsOf(w, term);
}
test("the card: the edit's own three answers; a Skill held while a command is on the screen keeps the hook's, so no press can approve the command", () => {
  const e = card(WIDE, { rid: "aaaaaa", at: 5, canAlways: true, ...EDIT }); assert.equal(e.screen, true); assert.equal(e.options.length, 3); assert.match(e.options[1].label, /switch to accept edits/);
  const s = card(BASH, { rid: "aaaaaa", at: 5, tool: "Skill", label: "", input: { skill: "greet" } }); assert.equal(s.screen, undefined); assert.equal(s.sig, undefined); assert.equal(s.tool, "Skill"); assert.deepEqual(s.options.map((o) => o.label), ["Yes", "No", "Answer in the terminal instead"]);
});
