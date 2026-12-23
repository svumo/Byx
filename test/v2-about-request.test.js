// Whose dialog is on the screen (v2/about-request.js). The Edit, Write and Skill screens are captures from Claude Code (paths invented), with the input its hook was given; the
// dialogs of the other tools in the table are written after them, except where a capture is named.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const ABOUT = require("../v2/about-request"), matchRequest = (req, rows) => ABOUT.matchRequest(req && req.tool ? { cwd: "/home/you/app", ...req } : req, rows);      // (the hook always sends the folder)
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
  assert.equal(matchRequest({ tool: "MultiEdit", input: { file_path: FAR, edits: [{ old_string: "zinc", new_string: "tin" }, EDIT.input] } }, WIDE), "maybe", "one of its edits is not on the screen");
  assert.equal(ABOUT.matchRequest(EDIT, WIDE), "maybe", "a bare name, and no folder to say which file it is"); assert.equal(matchRequest({ ...EDIT, cwd: "/home/you/app/sub" }, WIDE), "maybe");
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
  assert.equal(matchRequest(edit("x();", long, file), diff("a.js", "  9 -x();", "  9 +const answer = compute(theFirstArg…")), "maybe", "the end of the line is not shown");
  assert.equal(matchRequest(edit("x();", long, file), diff("a.js", "  9 -x();", "  9 +const answer = compute(theOtherArg…")), "no");
});
test("a hunk too long to fit: what is on the screen decides; with no changed line there, it is not certain", () => {
  const added = Array.from({ length: 80 }, (_, i) => "line number " + (i + 1)), big = edit("start", ["start", ...added].join("\n"));
  assert.equal(matchRequest(big, diff("far.txt", " 40 +line number 39", " 41 +line number 40", " ↓ 41 more lines")), "maybe", "the rest could be another edit's");
  assert.equal(matchRequest(big, diff("far.txt", "  9  start", ...added.map((l, i) => String(i + 10).padStart(3) + " +" + l))), "yes", "all of it is there");
  assert.equal(matchRequest(big, diff("far.txt", " 90  juniper bridge", " 91  kestrel meadow")), "maybe");
  assert.equal(matchRequest(big, diff("far.txt", " 40 +another line")), "no");
});
test("a Write: over an existing file, a new one, and one whose new text is off the screen", () => {
  assert.equal(matchRequest(WRITE, OVER), "yes");
  assert.equal(matchRequest({ tool: "Write", input: { file_path: "/home/you/app/over.txt", content: "new first line\nanother\n" } }, OVER), "no");
  assert.equal(matchRequest(WRITE, OVER.filter((l) => !/^\s+\d \+/.test(l))), "maybe");
  const hi = (content, file = "C:\\Users\\you\\projects\\example-app\\brand-new.txt") => ({ tool: "Write", cwd: "C:\\Users\\you\\projects\\example-app", input: { file_path: file, content } });
  assert.equal(matchRequest(hi("hi"), NEW), "yes"); assert.equal(matchRequest(hi("- hi"), NEW), "no"); assert.equal(matchRequest(hi("hi", "C:\\x\\new.txt"), NEW), "no");
});
test("two files of the same name are told apart by their folders where the dialog shows them", () => {
  const read = (file_path) => ({ tool: "Read", input: { file_path } });
  assert.equal(matchRequest(read("/home/you/app/a/index.js"), box("Read file", "Read(b/index.js)")), "no");
  for (const shown of ["../app/a/index.js", "index.js", "…/a/index.js"]) assert.equal(matchRequest(read("/home/you/app/a/index.js"), box("Read file", "Read(" + shown + ")")), "maybe", shown);
  for (const shown of ["a/index.js", "./a/index.js", "~/app/a/index.js", "/home/you/app/a/index.js"]) assert.equal(matchRequest(read("/home/you/app/a/index.js"), box("Read file", "Read(" + shown + ")")), "yes", shown);
  for (const shown of ["index.js.bak", "my-index.js", "~/other/a/index.js"]) assert.equal(matchRequest(read("/home/you/app/a/index.js"), box("Read file", "Read(" + shown + ")")), "no", shown);
});

// every kind of tool the hook can hold: what proves it. [tool, input, its dialog, the same tool asking for something else, "maybe" when its own dialog proves too little]
const TITLE = "What is the exact text contents of the <title> element of this page? Reply with only the title text.";
const TOOLS = [
  ["Bash", { command: "touch probe-file.txt", description: "x" }, BASH, ["touch probe-file.txt.bak", "touch probe"].map((command) => ({ command }))],
  ["PowerShell", { command: "Get-ChildItem\nGet-Date" }, box("PowerShell command", "  Get-ChildItem", "  Get-Date"), [{ command: "Get-ChildItem\nGet-Host" }]],
  ["REPL", { code: "const a = 1;\nawait tools.Read(a)" }, box("REPL", "const a = 1;", "await tools.Read(a)"), [{ code: "const a = 1;\nawait tools.Bash(a)" }]],
  ["Edit", EDIT.input, WIDE, [edit("hazel compass", "x").input]],
  ["MultiEdit", { file_path: FAR, edits: [EDIT.input] }, WIDE, [{ file_path: FAR, edits: [edit("hazel compass", "x").input] }]],
  ["Write", WRITE.input, OVER, [{ file_path: WRITE.input.file_path, content: "other" }]],
  ["NotebookEdit", { notebook_path: "/home/you/n.ipynb", new_source: "import os\nprint(1)" }, box("Edit notebook", "n.ipynb", "import os", "print(1)"), [{ notebook_path: "/home/you/n.ipynb", new_source: "import os\nprint(2)" }], "maybe"],
  ["Read", { file_path: "C:\\Users\\you\\projects\\example-app\\hello.txt" }, screen("permission-read-accept-edits"), [{ file_path: "C:\\Users\\you\\hello.txt" }]],
  ["Glob", { pattern: "**/*.env", path: "/home/you/other" }, box("Search files", 'Glob(pattern: "**/*.env", path: "../other")'), [{ pattern: "**/*.env", path: "/home/you/third" }, { pattern: "**/*.key" }]],
  ["Grep", { pattern: "TOKEN" }, box("Search", 'Grep(pattern: "TOKEN")'), [{ pattern: "SECRET" }]],
  ["LS", { path: "/home/you/other" }, box("List files", "LS(../other)"), [{ path: "/home/you/third" }]],
  ["WebFetch", { url: "https://example.com", prompt: TITLE }, screen("permission-webfetch-nofooter"), [{ url: "https://example.com", prompt: "What?" }, { url: "https://example.com" }, { url: "http://example.com", prompt: TITLE }, { url: "https://example.org" }, { url: "https://example.com/page" }]],
  ["WebSearch", { query: "weather in Oslo" }, box("Web search", "weather in Oslo"), [{ query: "weather in Rome" }, { query: "weather in" }, { query: "weather in Oslo", allowed_domains: ["example.com"] }]],
  ["Skill", { skill: "greet" }, SKILL, [{ skill: "gree" }, { skill: "deploy" }, { skill: "agree" }]],
  ["Agent", { description: "Find the tests", prompt: "long text", subagent_type: "x" }, box("Agent", "Find the tests"), [{ description: "Fix the tests" }], "maybe"],
  ["Task", { description: "Find the tests" }, box("Task", "Find the tests"), [{ description: "Find the" }]],
  ["mcp__github__create_issue", { repo: "you/app", title: "First", labels: 2 }, box("Tool use", 'github - create_issue(repo: "you/app", title: "First", labels: 2) (MCP)', "Opens an issue"), [{ repo: "you/app", title: "Second", labels: 2 }, { repo: "you/app", title: "First", labels: 3 }, { repo: "you/app", title: "First", labels: 22 }, { repo: "you/app", title: "First" }, { repo: "you/app", title: "First", labels: 2, draft: true }]],
  ["SomeNewTool", { target: "alpha", note: "beta" }, box("SomeNewTool", "target: alpha", "note: beta"), [{ target: "alpha", note: "gamma" }, { target: "beta", note: "alpha" }, { target: "alpha" }]],
  ["NoInput", {}, box("NoInput"), []],
];
test("what identifies a request, for every kind of tool", () => {
  for (const [tool, input, own, others, best = "yes"] of TOOLS) {
    assert.ok(DIALOG.livePermission(own), tool + ": the screen is a prompt");
    const cwd = /example-app/.test(JSON.stringify(input)) ? "C:\\Users\\you\\projects\\example-app" : "/home/you/app"; assert.equal(matchRequest({ tool, input, cwd, label: "" }, own), best, tool);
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
  assert.equal(matchRequest({ tool: "Bash", label: "touch probe-file.txt" }, BASH), "maybe", "an older hook sends only the label, which may be cut");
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
  const long = "npm test -- --reporter=dot --filter=permission-card &&";
  assert.equal(matchRequest(bash(long + " rm -rf build"), command([long, "rm -rf build"])), "yes", "wrapped at the end of the row");
  assert.equal(matchRequest(bash("echo rm -rf build"), command(["echo", "rm -rf build"])), "maybe", "two short rows are two commands, not one that wrapped");
  assert.equal(matchRequest(bash("rm -rf ab"), command(["rm -rf a b"])), "maybe", "a space is part of the command");
  assert.equal(matchRequest(bash("if x:\n  a\nb"), command(["if x:", "  a", "  b"])), "maybe", "so is an indent");
  assert.equal(matchRequest({ tool: "Bash", input: { command: "ls", dangerouslyDisableSandbox: true } }, command(["ls"])), "maybe", "an argument the dialog does not show");
  assert.equal(matchRequest(bash("ls"), command(["ls"]).map((l) => l.replace("Bash command", "Bash command (unsandboxed)"))), "maybe", "a title that says more");
  assert.equal(matchRequest({ tool: "Bash", input: { command: "ls", timeout: 5000, run_in_background: true } }, command(["ls"])), "yes", "how long and where it runs do not change what is allowed");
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

test("numbers, booleans, lists and objects count, each next to its own key", () => {
  const ask = (input) => ({ tool: "mcp__github__add_comment", input }), call = (args, server = "github") => box("Tool use", server + " - add_comment(" + args + ") (MCP)");
  assert.equal(matchRequest(ask({ comment_id: 5 }), call("comment_id: 5")), "yes");
  for (const args of ["comment_id: 7", "comment_id: 55", "other_id: 5", "comment_id: 5, force: true", ""]) assert.equal(matchRequest(ask({ comment_id: 5 }), call(args)), "maybe", args);
  assert.equal(matchRequest(ask({ comment_id: 5 }), call("comment_id: 5", "gitlab")), "maybe", "another server's tool of the same name");
  assert.equal(matchRequest(ask({ a: 5, b: 7 }), call("a: 7, b: 5")), "maybe", "swapped");
  assert.equal(matchRequest(ask({ on: false }), call("on: true")), "maybe"); assert.equal(matchRequest(ask({ on: false }), call("on: false")), "yes");
  const deep = { labels: ["bug", "ui"], at: { line: 3, side: "left" } };
  for (const args of ['labels: ["bug","ui"], at: {"line":3,"side":"left"}', 'labels: ["bug", "ui"], at: {"line": 3, "side": "left"}']) assert.equal(matchRequest(ask(deep), call(args)), args.includes('", "') || !args.includes(', "') ? "yes" : "maybe", args);
  assert.equal(matchRequest(ask(deep), call('labels: ["bug","ux"], at: {"line":3,"side":"left"}')), "maybe"); assert.equal(matchRequest(ask(deep), call('labels: ["bug","ui"], at: {"line":4,"side":"left"}')), "maybe");
  assert.equal(matchRequest(ask({ body: "x".repeat(50) }), call('body: "xxxx…')), "maybe", "a text that is cut");
  assert.equal(matchRequest({ tool: "SomeNewTool", input: { count: 5 } }, box("SomeNewTool", "count: 7")), "maybe"); assert.equal(matchRequest({ tool: "SomeNewTool", input: { count: 5 } }, box("SomeNewTool", "count: 5")), "yes");
  assert.equal(matchRequest({ tool: "NoInput", input: {} }, box("NoInput", "force: true")), "maybe");
});
test("arguments of the built-in tools that the dialog does not show, and more in the dialog than was asked", () => {
  const maybe = (tool, input, rows, why) => assert.equal(matchRequest({ tool, input }, rows), "maybe", why);
  maybe("Grep", { pattern: "TOKEN", glob: "*.env" }, box("Search", 'Grep(pattern: "TOKEN")'), "a filter");
  maybe("Grep", { pattern: "TOKEN" }, box("Search", 'Grep(pattern: "TOKEN", path: "/etc")'), "a folder nobody asked for");
  maybe("Glob", { pattern: "*.env", path: "/home/you/app/sub" }, box("Search files", 'Glob(pattern: "*.env", path: "../sub")'));
  maybe("Read", { file_path: "/home/you/app/a.js", offset: 40 }, box("Read file", "Read(a.js)"));
  maybe("Skill", { skill: "greet", args: "everyone" }, SKILL, "the skill's arguments");
  maybe("WebSearch", { query: "weather in Oslo" }, box("Web search", "weather in Oslo tomorrow"));
  const fetch = (...rows) => ["─".repeat(60), " Fetch", " Claude wants to fetch content from example.com", "╌".repeat(60), ...rows, "╌".repeat(60), " Do you want to allow Claude to fetch this content?", " ❯ 1. Yes", "   2. No (esc)"];
  maybe("WebFetch", { url: "https://example.com/pa", prompt: "x" }, fetch(" url: https://example.com/", "   page?x=1", " prompt: x"), "a longer address that wraps");
});
test("an edit and a write: what the rows leave open is not certain", () => {
  const file = "/home/you/app/a.js", rows = (...r) => diff("a.js", ...r), all = (e) => ({ ...e, input: { ...e.input, replace_all: true } });
  const twice = rows("  5 -a = 1;", "  5 +a = 2;", "  6  mid", "  7 -b = 1;", "  7 +b = 2;");
  assert.equal(matchRequest(edit("1", "2", file), twice), "maybe", "changed twice, asked for once"); assert.equal(matchRequest(all(edit("1", "2", file)), twice), "yes");
  assert.equal(matchRequest(edit("x\ny", "p\nq", file), rows("  1 -x", "  1 +p")), "maybe", "half of the edit");
  assert.equal(matchRequest(edit("a\nb", "b\na\nc", file), rows("  1 -a", "  1 +a", "  2 +c")), "maybe", "the same lines in another order");
  assert.equal(matchRequest(edit("  x", "    x", file), rows("  1 -  x", "  1 +      x")), "maybe", "another indent"); assert.equal(matchRequest(edit("  x", "    x", file), rows("  1 -  x", "  1 +    x")), "yes");
  assert.equal(matchRequest(edit("a | b", "a || b", file), rows("  1 -a | b", "  1 +a b")), "maybe", "a pipe is part of the line");
  assert.equal(matchRequest(edit("x\n", "x\n\ny\n", file), rows("  1  x", "  2 +", "  3 +y")), "yes", "an empty line");
  const two = { tool: "MultiEdit", input: { file_path: file, edits: [{ old_string: "one", new_string: "1" }, { old_string: "two", new_string: "2" }] } };
  assert.equal(matchRequest(two, rows("  1 -one", "  1 +1", "  2  mid", "  3 -two", "  3 +2")), "yes"); assert.equal(matchRequest(two, rows("  1 -one", "  1 +1")), "maybe");
  const made = (content, ...r) => matchRequest({ tool: "Write", input: { file_path: file, content } }, rows(...r).map((l) => l.replace("Edit file", "Create file")));
  assert.equal(made("a\n\nb\n", "  1 a", "  2", "  3 b"), "yes"); assert.equal(made("a\nb\nc\n", "  1 a", "  2 b"), "maybe"); assert.equal(made("a\nb\n", "  1 b", "  2 a"), "maybe"); assert.equal(made("a\nb\n", "  1 a", "  2 b", " ↓ 3 more lines"), "maybe");
});

function card(rows, held) {
  const term = { id: "t1", p: { pid: 1 }, needsInput: { type: "permission_hook", hook: true, message: "Allow?", at: 5 } };
  const sn = createScreenNeeds({ terms: { screenLines: () => rows, permRequest: () => held, flagNeeds: () => false, clearNeeds: () => false, write: () => true }, now: () => 1000, formHoldMs: 0, sleep: async () => {} });
  const w = { id: "t1", scr: sn.newState(), norm: null }; sn.scan(w, term); sn.scan(w, term); return sn.needsOf(w, term);
}
test("the card: the edit's own three answers; a Skill held while a command is on the screen keeps the hook's, so no press can approve the command", () => {
  const e = card(WIDE, { rid: "aaaaaa", at: 5, canAlways: true, cwd: "/home/you/app", ...EDIT }); assert.equal(e.screen, true); assert.equal(e.options.length, 3); assert.match(e.options[1].label, /switch to accept edits/);
  const s = card(BASH, { rid: "aaaaaa", at: 5, tool: "Skill", label: "", input: { skill: "greet" } }); assert.equal(s.screen, undefined); assert.equal(s.tool, "Skill"); assert.deepEqual(s.options.map((o) => o.label), ["Yes", "No", "Answer in the terminal instead"]);
});

test("a captured web search at 46 columns: the query proves it, another query or a wider search does not", () => {
  const { matchRequest } = require("../v2/about-request"), rows = screen("claude-websearch-46");
  const m = (input) => matchRequest({ tool: "WebSearch", input, cwd: "/work" }, rows);
  assert.equal(m({ query: "node.js release schedule", mode: "standard" }), "yes");
  assert.equal(m({ query: "node.js release schedule" }), "yes");
  for (const input of [{ query: "node.js release", mode: "standard" }, { query: "node.js release schedule 2027" }, { query: "node.js release schedule", mode: "extended" }, { query: "node.js release schedule", allowed_domains: ["example.com"] }]) assert.notEqual(m(input), "yes", JSON.stringify(input));
  assert.equal(matchRequest({ tool: "WebSearch", input: { query: "node.js release schedule" } }, rows.map((r) => r.replace('schedule")', 'schedule") && more'))), "maybe");
});

test("the hook's own copy of a request proves it too: its arguments stay in the order of the call", () => {
  const { matchRequest } = require("../v2/about-request"), { describe } = require("../server/terminal-perm");
  const via = (tool_name, tool_input, rows) => { const d = describe({ tool_name, tool_input, cwd: "/work" }); assert.deepEqual(Object.keys(d.input), Object.keys(tool_input)); return matchRequest(d, rows); };
  assert.equal(via("Grep", { pattern: "TOKEN", path: "/etc" }, box("Search", 'Grep(pattern: "TOKEN", path: "/etc")')), "yes");
  const get = { owner: "me", repo: "app", path: "a.txt" }, call = (p) => box("Tool use", 'github - get_file(owner: "me", repo: "app", path: "' + p + '") (MCP)');
  assert.equal(via("mcp__github__get_file", get, call("a.txt")), "yes");
  assert.notEqual(via("mcp__github__get_file", get, call("b.txt")), "yes");
  const long = describe({ tool_name: "Write", tool_input: { content: "x".repeat(50000), file_path: "a.txt" } });
  assert.deepEqual(Object.keys(long.input), ["content", "file_path"]); assert.equal(long.input.file_path, "a.txt", "a long field still does not push the path out");
});
