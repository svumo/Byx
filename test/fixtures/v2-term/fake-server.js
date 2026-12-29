"use strict";
// A stand-in for the Byx server, only for looking at the v2 terminal chat in a browser without a real Claude Code terminal
// (so no account usage is spent). It serves the built console (public/v2) and replays the captured fixtures in this folder over
// the same /ws messages the terminal bridge speaks (v2/terminal-bridge.README.md). Nothing here is used by the real server.
//   node test/fixtures/v2-term/fake-server.js [port] [--cap]      (default 8618; run `npm run web:build` first)
//   BYX_FAKE_DEMO=1: the README pictures' data instead (test/fixtures/v2-term/demo-data.js; see CONTRIBUTING.md, Remaking the screenshots).
//   BYX_FAKE_KINDS=1: the account kinds the permission picker tells apart (test/v2-auto-mode-browser.test.js): a Copilot account "cop" and a routed Claude folder "rt" (Z.ai GLM)
//   beside the Claude ones, a chat on each (t31, t32), and a Claude chat whose Claude Code has no Auto (t33: v2_term_mode to auto is answered with notAvailable). Off by default.
//   v2_term_list always carries the server's `modes` (plan, acceptEdits, auto, default) and v2_term_mode is always answered, as the real bridge does (v2/term-restarts.js).
//   --cap: the terminal cap is full (4 of 4 running, src/terminals/capacity.ts): two rows Byx closed (idle, and recycled), a tmux session no row owns,
//   and a new chat is refused with the server's at_capacity message.
const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");
const T = require("../../../v2/transcript.js");
const { spendOf } = require("../../../v2/term-spend.js"), { DEFAULTS: PRICES } = require("../../../server/prices.js");      // the real totals, over the fixture's own messages

const CAP = process.argv.includes("--cap"), { fullMessage } = require("../../../src/terminals/capacity.ts");
const PORT = +process.argv[2] || 8618, ROOT = path.join(__dirname, "..", "..", "..", "public");
// The REAL live browser (v2/livebrowser.js) runs here too, so the Web tab can be driven in a browser against a real Chrome. It uses its own profile slot ("livetest").
const LB = require("../../../v2/livebrowser").createLiveBrowser({ slots: ["livetest"], blockedPorts: [PORT], log() {}, leaseWaitMs: 4000 });
process.on("exit", () => { try { LB.stop(); } catch { /* ignore */ } }); for (const sg of ["SIGINT", "SIGTERM"]) process.on(sg, () => { try { LB.stop(); } catch { /* ignore */ } process.exit(0); });
const norm = T.createNormalizer(); norm.push(fs.readFileSync(path.join(__dirname, "transcript-sample.jsonl"), "utf8"));
const real = norm.items();
// BYX_FAKE_NOW (ms): a fixed "now" for the data, so two runs (or two OSes: scripts/parity/shots.js) draw the same "2 min ago" labels
const now = Number(process.env.BYX_FAKE_NOW) || Date.now(), t0 = (m) => now - m * 60000;
// BYX_FAKE_DEMO=1: demo data for the README pictures (demo-data.js: four made-up projects, no failures, no usage). Off by default: every reply below is then what it always was.
const { applyCors } = require("../../../server/security-headers.js");
const DEMO_ORIGINS = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"];
const DEMO = process.env.BYX_FAKE_DEMO === "1", D = DEMO ? require("./demo-data.js").build(now) : null, PAGES = DEMO ? require("./demo-pages.js").create(now, D) : null;
const tool = (id, name, label, input, status = "done", out = "ok", decision = "once") => ({ type: "tool_use", id, name, label, input, status, result: status === "running" ? null : { text: out, isError: status === "error", decision } });
const asst = (id, at, blocks) => ({ type: "message", id, role: "assistant", at, model: "claude-sonnet-5-5", sidechain: false, blocks, usage: { input: 2, output: 80, cacheWrite: 900, cacheRead: 41000 } });
const user = (id, at, text) => ({ type: "message", id, role: "user", at, sidechain: false, blocks: [{ type: "text", text }] });

const long = [
  user("u1", t0(60), "Make the usage bars on Fleet thicker, then check it at 1280 wide."),
  asst("a1", t0(59), [{ type: "thinking", text: "The strip lives in web/src/ui/fleet.js. I should read it before touching the CSS." }, tool("k1", "Read", "web/src/ui/fleet.js", { file_path: "web/src/ui/fleet.js" }, "done", "...file text..."), tool("k2", "Grep", "meter", { pattern: "meter" }, "done", "web/src/components.css:41: .meter {")]),
  asst("a2", t0(58), [{ type: "text", text: "I changed the strip in `web/src/components.css` and I'm checking the layout now.\n\n| width | before | after |\n|---|---|---|\n| bar | 4px | 8px |" }, tool("k3", "Edit", "components.css", { file_path: "web/src/components.css", old_string: "height: 5px", new_string: "height: 8px" }, "done", "The file has been updated.")]),
  { type: "message", id: "s1", role: "assistant", at: t0(58), sidechain: true, blocks: [{ type: "text", text: "subagent chatter" }] },
  { type: "turn_end", id: "te1", at: t0(57), durationMs: 94000 },
  { type: "swap", id: "swap-1", at: t0(30), from: "default", to: "work" },
  user("u2", t0(29), "Carry on, and run the tests."),
  asst("a3", t0(28), [tool("k4", "Bash", "npm test", { command: "npm test" }, "error", "not ok 14 - v2 web: accent keeps 4.5:1 contrast\nexpected 4.5, got 4.21", "once")]),
  asst("a4", t0(27), [{ type: "text", text: "One test failed on contrast for `#4a62e0`. Fixing that now." }]),
  { type: "compact", id: "c1", at: t0(20), text: "Summary: made Fleet bars 8px; one contrast test failing." },
  { type: "turn_end", id: "te2", at: t0(19), durationMs: 41000 },
];

const T_ = {
  t1: { id: "t1", name: "Probe run", cwd: "C:\\Users\\you\\projects\\example-app", project: null, account: "default", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "idle", needs: null, failure: null, live: true, pid: 4101, turns: 2, sid: "735fcb7c", title: "Create probe.txt", createdAt: t0(90), lastActiveAt: t0(2), items: real.slice() },
  t2: { id: "t2", name: "Approve a command", cwd: "C:\\Users\\you\\byx", project: "byx", account: "spare", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "needs_you", failure: null, live: true, pid: 4102, turns: 1, sid: "aa", title: "Fix the usage strip on Fleet", createdAt: t0(30), lastActiveAt: t0(1),
    needs: { kind: "permission", message: "Claude needs your permission", at: t0(8), question: "Do you want to run npm run web:build?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "Yes, and don't ask again for npm run web:build commands in C:\\Users\\you\\byx", choice: "allow_task" }, { n: 3, label: "No", choice: "deny" }], choices: ["allow_once", "allow_task", "deny"] },
    items: [user("p1", t0(9), "Build the console and check the bundle size."), asst("p2", t0(8), [{ type: "text", text: "Running the build." }, tool("pk1", "Bash", "npm run web:build", { command: "npm run web:build" }, "running")])] },
  t3: { id: "t3", name: "Limit hit", cwd: "C:\\Users\\you\\byx", project: "byx", account: "default", model: "claude-sonnet-5-5", permissionMode: "acceptEdits", source: "ui", status: "failed", needs: null, failure: { kind: "rate_limit", message: "You have hit your usage limit. Resets at 15:10.", at: t0(3) }, live: true, pid: 4103, turns: 4, sid: "bb", title: "Refactor the sidebar", createdAt: t0(200), lastActiveAt: t0(3), items: long.slice(0, 5) },
  t4: { id: "t4", name: "Long chat", cwd: "C:\\Users\\you\\byx", project: "byx", account: "work", model: "claude-opus-5", permissionMode: "default", source: "ui", status: "idle", needs: null, failure: null, live: true, pid: 4104, turns: 9, sid: "cc", title: "Fix the usage strip on Fleet", createdAt: t0(300), lastActiveAt: t0(19), items: long, stats: { tokens: 82000, window: 200000, pct: 41, model: "claude-opus-5", title: "Fix the usage strip on Fleet", partial: false } },
  t5: { id: "t5", name: "Old terminal", cwd: "C:\\Users\\you", project: null, account: "spare", model: "", permissionMode: "default", source: "ui", status: "stopped", needs: null, failure: null, live: false, pid: null, turns: 3, sid: "dd", title: null, createdAt: t0(2000), lastActiveAt: t0(1500), exitCode: 0, items: [] },
  // t7: a plan waiting for approval after a run of REPL / Poll calls with signature-only thinking between them (what a real Claude Code session writes), an interrupt, a slash command and a markdown reply
  t7: { id: "t7", name: "Plan", cwd: "/srv/projects/app", project: "app", account: "default", model: "claude-opus-5", permissionMode: "plan", source: "ui", status: "needs_you", failure: null, live: true, pid: 4107, turns: 1, sid: "ff", title: "Plan the chat redesign", createdAt: t0(10), lastActiveAt: t0(0),
    needs: { kind: "plan", message: "Claude Code needs your approval for the plan", at: t0(0), question: "Claude has written up a plan and is ready to execute. Would you like to proceed?", plan: "# Plan\n1. Fold tool calls\n2. Hide empty thinking", options: [{ n: 1, label: "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session", choice: null }, { n: 2, label: "Yes, manually approve edits", choice: "allow_once" }, { n: 3, label: "Tell Claude what to change shift+tab to approve with this feedback ctrl+g to edit in Vim · ~/.claude/plans/example-plan.md", choice: null }] },
    items: [user("p1", t0(9), "Plan the chat redesign."),
      asst("p2", t0(9), [{ type: "thinking", text: "" }, tool("pk1", "REPL", "const r = await $`rg -n chat web/src`", { code: "x" }), tool("pk2", "Poll", "", {})]),
      asst("p3", t0(8), [{ type: "thinking", text: "" }, tool("pk3", "REPL", "await edit(TD, [", { code: "y" }), tool("pk4", "Poll", "", {}), tool("pk5", "Bash", "npm test", { command: "npm test" })]),
      user("pi1", t0(8), "[Request interrupted by user]"), user("pi2", t0(8), "<command-name>/compact</command-name><command-args>keep the plan</command-args>"),
      asst("p4", t0(7), [{ type: "thinking", text: "The groups should read as one line each. Poll is plumbing." }, { type: "text", text: "## What I found\n\nThe chat shows **every** tool call as its own row. Two fixes:\n\n- Fold calls into one line, like *Ran 3 commands*\n- [x] Hide empty `Thinking` rows\n  - they hold only a signature\n\n> Thinking text is not saved by Claude Code.\n\n```js\nconst entries = buildTimeline(items);\n```\n\nSee [the docs](https://example.com/docs)." }]),
      asst("p5", t0(6), [tool("pk6", "ExitPlanMode", "", { plan: "# Plan" }, "running")])] },
  t6: { id: "t6", name: "Working", cwd: "C:\\Users\\you\\byx", project: "byx", account: "default", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "running", needs: null, failure: null, live: true, pid: 4106, turns: 1, sid: "ee", title: "Check the layout", createdAt: t0(5), lastActiveAt: t0(0), items: [user("w1", t0(2), "Check the layout at 1280."), asst("w2", t0(1), [tool("wk1", "Read", "fleet.js", { file_path: "fleet.js" }, "running")])] },
};
// BYX_FAKE_AGENTS=1: a chat with sub-agents and a background job (agents-fixture.js). Off by default.
const AGENTS = process.env.BYX_FAKE_AGENTS === "1" ? require("./agents-fixture.js").create(now) : null;
if (AGENTS) for (const c of AGENTS.chats) T_[c.id] = c;
// BYX_FAKE_FULL=1: t4's context window is nearly full and it reports what runs beside its main turn (the details panel's red "Context is full" card and its
// "Running now" rows: lib/detailsView.js). Off by default (parity shots unchanged).
if (process.env.BYX_FAKE_CARDS === "1") {      // activity cards: finished, failed and working, under each CLI's tool names
  const at = (s) => now - 90000 + s * 1000, timed = (b, from, to, extra = {}) => ({ ...b, startedAt: at(from), ...(to == null ? {} : { endedAt: at(to) }), ...extra });
  const cards = (id, title, n) => {
    const t = (i, name, input, status, out, label = "") => tool(id + i, n[name] || name, label, input, status, out);
    const look = [timed(t("a", "mcp__github__list_issues", {}), 0, 1), timed(t("b", "grep", { pattern: "hidden items" }, "done", "Found 6 matches"), 2, 3), timed(t("c", "read", { file_path: "/demo/cart.js", path: "/demo/cart.js" }), 3, 4),
      timed(t("d", "edit", { file_path: "/demo/cart.js", old_string: "return total;", new_string: "return total - hidden;", old_str: "return total;", new_str: "return total - hidden;" }), 4, 6, { lines: { add: 12, del: 4 } })];
    return [user(id + "p1", at(0), "The cart total counts hidden items."), asst(id + "1", at(1), [...look, timed(t("e", "run", { command: "npm test" }), 7, 40)]),
      asst(id + "2", at(41), [{ type: "text", text: "One test still expects the old total." }, timed(t("f", "run", { command: "npm test" }, "error", "Tests: 1 test failed"), 42, 55), timed(t("g", "run", { command: "git status" }), 55, 56)]),
      asst(id + "3", at(57), [{ type: "text", text: "Updating it." }, timed(t("h", "read", { file_path: "/demo/cart.test.js", path: "/demo/cart.test.js" }), 58, 59), timed(t("i", "run", { command: "npm test", description: "Running the tests" }, "running"), 60, null)])];
  };
  const chats = { claude: { run: "Bash", read: "Read", edit: "Edit", grep: "Grep" }, copilot: { run: "powershell", read: "view", edit: "edit" }, codex: { run: "shell", read: "read_file", edit: "apply_patch", grep: "rg" } };
  Object.entries(chats).forEach(([cli, names], i) => { const id = "t" + (80 + i); T_[id] = { ...T_.t6, id, name: "Activity " + cli, title: "Activity card (" + cli + ")", pid: 4180 + i, sid: "act-" + cli, items: cards(id, cli, names) }; });
  // t84: a finished job whose title and steps are longer than a line (test/v2-activity-fold-browser.test.js), and a job nobody described
  const wordy = "Check that the cart total leaves out hidden items on every page that shows it, also when a coupon was used and the page was opened from an old link";
  const inJob = (i, name, input, status, extra) => timed({ ...tool("t84" + i, name, "", input, status), inner: true, scriptId: "t84s" }, 1, 9, extra);
  T_.t84 = { ...T_.t1, id: "t84", name: "Long lines", title: "Long lines", pid: 4184, sid: "act-long", items: [user("t84p1", at(0), "Check the cart."),
    asst("t841", at(1), [timed({ ...tool("t84s", "REPL", "", { code: "x", description: wordy }), script: { state: "ended" } }, 1, 20), inJob("a", "Edit", { file_path: "/demo/" + "cart-total-without-hidden-items-".repeat(5) + ".js", old_string: "a", new_string: "b", description: wordy }, "done", { lines: { add: 120, del: 34 } }),
      inJob("b", "Bash", { command: "npm test", description: "Run the tests of " + "averyveryverylongfilenamewithoutanyspaces".repeat(4) + ".test.js" }, "error")]),
    asst("t842", at(30), [{ type: "text", text: "Done." }]), asst("t843", at(31), [timed(tool("t84c", "Bash", "", { command: "git status" }), 31, 32), timed(tool("t84d", "Bash", "", { command: "git diff" }), 32, 33)])] };
  // t83: a long running chat for the fold (test/v2-activity-fold-browser.test.js): two finished cards, then an open card whose last call still runs, a marker line, a long text
  // and the card the chat works in. GET /fake/cards-step?id=&step=&status= ends that call (the card folds) or starts it again (it opens).
  const para = (w, n) => Array.from({ length: n }, (_, i) => w + " paragraph " + (i + 1) + ": the total is summed per line, and a hidden line counts for nothing.").join("\n\n");
  const tk = (i, name, input, status) => tool("t83" + i, name, "", input, status);
  T_.t83 = { ...T_.t6, id: "t83", name: "Activity fold", title: "Activity card (fold)", pid: 4183, sid: "act-fold", items: [user("t83p1", at(0), "The cart total counts hidden items."),
    asst("t831", at(1), [timed(tk("a", "Read", { file_path: "/demo/cart.js" }), 0, 1)]), asst("t832", at(2), [{ type: "text", text: para("Before", 24) }]),
    asst("t833", at(3), [timed(tk("b", "Grep", { pattern: "hidden" }), 2, 3)]), asst("t834", at(4), [{ type: "text", text: "Reading the cart." }]),
    asst("t835", at(5), [timed(tk("c", "mcp__github__list_issues", {}), 4, 5), timed(tk("d", "Grep", { pattern: "total" }), 5, 6), timed(tk("e", "Read", { file_path: "/demo/cart.test.js" }), 6, 7), timed(tk("f", "Edit", { file_path: "/demo/cart.js", old_string: "a", new_string: "b" }), 7, 8), timed(tk("g", "Bash", { command: "npm test" }, "running"), 9, null)]),
    asst("t836", at(10), [{ type: "text", text: para("Between", 8) }]), asst("t837", at(11), [{ type: "text", text: "MARK-BELOW the card" }]), asst("t838", at(12), [{ type: "text", text: para("After", 40) }]),
    asst("t839", at(13), [timed(tk("h", "Bash", { command: "npm run build" }, "running"), 14, null)])] };
  // t85: one job at work with many calls (its newest five show). GET /fake/cards-step?id=t85&add=1 ends its last call and starts another.
  T_.t85 = { ...T_.t6, id: "t85", name: "Many steps", title: "Many steps", pid: 4185, sid: "act-many", items: [user("t85p1", at(0), "Read the logs."), asst("t851", at(1), [{ type: "text", text: para("Before", 24) }]),
    asst("t852", at(2), Array.from({ length: 20 }, (_, i) => timed(tool("t85s" + i, "Bash", "", { command: "cat log-" + i }, i === 19 ? "running" : "done", Array.from({ length: 60 }, (_x, n) => "line " + n).join("\n")), i, i === 19 ? null : i + 1)))] };
}
if (process.env.BYX_FAKE_FULL === "1") Object.assign(T_.t4, { status: "running", stats: { ...T_.t4.stats, tokens: 188000, pct: 94 }, activity: { subagents: 1, background: 2, monitors: 1 } });
// BYX_FAKE_ACTIVITY=1: chats whose main turn ended but whose background work still runs (src/terminals/bridge/activity.ts), for the chat list pictures
// (scripts/parity/shots-chats.js): a monitor, two background jobs, and a working chat with a sub-agent. Off by default.
if (process.env.BYX_FAKE_ACTIVITY === "1") {
  T_.t6.activity = { subagents: 1, background: 0, monitors: 0 };  T_.t8 = { ...T_.t4, id: "t8", name: "Release watch", title: "Watch the release run", status: "idle", turns: 3, sid: "s8", pid: 4108, createdAt: t0(40), lastActiveAt: t0(1), activity: { subagents: 0, background: 0, monitors: 1 }, items: T_.t6.items.slice(0, 1) };
  T_.t9 = { ...T_.t4, id: "t9", name: "Rollback", title: "Roll back the voice brain", cwd: "C:\\Users\\you\\notes", project: null, status: "idle", turns: 2, sid: "s9", pid: 4109, createdAt: t0(50), lastActiveAt: t0(4), activity: { subagents: 0, background: 2, monitors: 0 }, items: T_.t6.items.slice(0, 1) };
}
if (CAP) {
  Object.assign(T_.t1, { status: "stopped", live: false, pid: null, closedIdle: { why: "recycled", at: t0(4) } });
  Object.assign(T_.t5, { closedIdle: { why: "idle", at: t0(1500) } });
}
// BYX_FAKE_STATES=1: extra chats for looking at every chat state (the redesign's #states figures): a failed turn, an account that is not signed in,
// one Byx closed for memory, one near its memory limit, a question form and the review page of a longer form. Off by default (parity shots unchanged).
const FAKE_LIB = {
  "/api/v2/attachments": { ok: true, data: { everywhere: [{ type: "skill", id: "grilling", mode: "on" }, { type: "skill", id: "handoff", mode: "on" }], "project:byx": [{ type: "skill", id: "ui-check", mode: "on" }, { type: "skill", id: "release-notes", mode: "on" }] } },
  "/api/v2/skills": { ok: true, skills: [
    { id: "grilling", name: "grilling", description: "Interviews you about a plan, one round at a time.", sources: [{ kind: "user", root: ".claude" }, { kind: "user", root: ".claude-work" }] },
    { id: "release-notes", name: "release-notes", description: "Writes the release notes from the merged PRs.", sources: [{ kind: "project", root: "byx" }] },
    { id: "ui-check", name: "ui-check", description: "Checks a UI change at the project's widths.", sources: [{ kind: "user", root: ".claude-work" }] },
    { id: "handoff", name: "handoff", description: "Writes a hand-off note for another chat.", sources: [{ kind: "user", root: ".claude" }] },
    { id: "tdd", name: "tdd", description: "Test first: red, green, refactor.", sources: [{ kind: "user", root: ".claude" }] }] },
  "/api/v2/mcp": { ok: true, file: "/home/demo/.byx/mcp.json", servers: [{ name: "files", transport: "command", hint: "node files-mcp.js", valid: true, needsEnv: [], missingEnv: [] }, { name: "tickets", transport: "http", hint: "https://tickets.example.test/mcp", valid: true, needsEnv: ["TICKETS_TOKEN"], missingEnv: ["TICKETS_TOKEN"] }] },
  "/api/v2/prompts": { ok: true, prompts: [{ id: "p1", title: "Summarise this chat", body: "Summarise this chat in three short lines." }] },
  "/api/library": { ok: true, exists: true, installed: false, counts: { agent: 2, command: 1 }, items: [
    { type: "agent", id: "explore.md", name: "explore", description: "Read-only search across many files.", sources: ["work"] },
    { type: "agent", id: "plan.md", name: "plan", description: "Designs an implementation plan.", sources: ["work"] },
    { type: "command", id: "review.md", name: "review", description: "Review the current diff.", sources: ["work"] }] },
};
if (process.env.BYX_FAKE_STATES === "1") {
  const base = { cwd: "/home/demo/projects/demo-app", project: "demo-app", account: "default", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", needs: null, failure: null, live: true, turns: 1, createdAt: t0(30), lastActiveAt: t0(1) };
  const said = (p) => [user(p + "u", t0(3), "tidy the signup form copy, keep it short"), asst(p + "a", t0(2), [{ type: "text", text: "Done. Every field has a one-line hint now, and the long intro is gone." }])];
  Object.assign(T_, {
    t21: { ...base, id: "t21", name: "Run the link checker", title: "Run the link checker", status: "failed", pid: 4121, sid: "s21", failure: { kind: "error", message: "API Error: 529 Overloaded. Try again in a moment." }, items: said("f") },
    t22: { ...base, id: "t22", name: "First look at the project", title: "First look at the project", status: "idle", pid: 4122, sid: "s22", needsLogin: true, items: [] },
    t23: { ...base, id: "t23", name: "Stats from the sample data", title: "Stats from the sample data", status: "stopped", live: false, pid: null, sid: "s23", exitCode: 0, closedIdle: { why: "memory", at: t0(4) }, items: said("m") },
    t24: { ...base, id: "t24", name: "Chart the sample data", title: "Chart the sample data", status: "running", pid: 4124, sid: "s24", memWarn: { rss: 3.4 * 1024 ** 3, max: 4 * 1024 ** 3 }, items: said("w") },
    // Settings › Accounts › Sign in: a sign-in terminal (the CLI's own sign-in command) still running, and one that ended on the same login as another profile
    t41: { ...base, id: "t41", name: "Sign in: work", title: "Sign in: work", cwd: "/home/demo", project: "", account: "work", source: "login", status: "starting", pid: 4141, sid: "s41", turns: 0, items: [] },
    // ... and one whose login was found: it went on as a normal chat on that account ("You're set up" over it, with Hide)
    t43: { ...base, id: "t43", name: "work", title: null, cwd: "/home/demo", project: "", account: "work", status: "idle", pid: 4143, sid: "s43", turns: 0, signedInAt: t0(1), items: [] },
    // ... and one turned into a chat while nothing ran (a sign-in that ended under an older build): "You're set up" with Start chat and Hide
    t44: { ...base, id: "t44", name: "work", title: null, cwd: "/home/demo", project: "", account: "work", status: "stopped", live: false, pid: null, sid: "s44", exitCode: 0, turns: 0, signedInAt: t0(2), items: [] },
    t42: { ...base, id: "t42", name: "Sign in: spare", title: "Sign in: spare", cwd: "/home/demo", project: "", account: "spare", source: "login", status: "stopped", live: false, pid: null, sid: "s42", exitCode: 0, turns: 0, items: [] },
    t25: { ...base, id: "t25", name: "Inbox first look", title: "Inbox first look", status: "needs_you", pid: 4125, sid: "s25", items: said("q"),
      needs: { kind: "question", message: "Claude has a question", at: t0(0), question: "Which inbox should load first?", form: { questions: [
        { question: "Which inbox should load first?", header: "Inbox", multiSelect: false, options: [{ label: "The shared inbox", description: "Everyone on the team sees it" }, { label: "My own inbox", description: "Only messages sent to you" }] }] } } },
    t26: { ...base, id: "t26", name: "Inbox settings", title: "Inbox settings", status: "needs_you", pid: 4126, sid: "s26", items: said("r"),
      needs: { kind: "review", message: "Submit your answers?", at: t0(0), question: "Submit your answers?", options: [{ n: 1, label: "Submit answers" }, { n: 2, label: "Cancel" }],
        review: { answers: [{ question: "Which inbox should load first?", answer: "The shared inbox" }, { question: "Show unread counts?", answer: "Per inbox" }, { question: "Who gets the daily summary?", answer: "" }], warning: "You have not answered all questions" } } },
  });
}
// BYX_FAKE_PERM=1: one chat for each shape of the permission card (ui/permCard.js): run, edit, write, MCP, four options from the screen, shortened, a web search. Off by default.
if (process.env.BYX_FAKE_PERM === "1") {
  const yes = { n: 1, label: "Yes", choice: "allow_once" };
  const hook = [yes, { n: 2, label: "Yes, and don't ask again this session", choice: "allow_task" }, { n: 3, label: "No", choice: "deny" }, { n: 4, label: "Answer in the terminal instead", choice: null }];
  const ask = (n, name, extra) => { const id = "t" + n; T_[id] = { id, name, title: name, cwd: "C:\\Users\\you\\projects\\example-app", project: null, account: "default", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "needs_you", failure: null, live: true, turns: 1, pid: 4200 + n, sid: "perm" + n, createdAt: t0(20), lastActiveAt: t0(0), items: [user(id + "u", t0(2), name + " for me.")],
    needs: { kind: "permission", at: t0(0), message: "Claude needs your permission", question: "Do you want to proceed?", options: hook, via: "hook", ...extra } }; };
  ask(51, "Run the tests", { tool: "Bash", input: { command: "npm test -- --reporter=spec" }, cwd: "C:\\Users\\you\\projects\\example-app" });
  ask(52, "Edit the greeting", { tool: "Edit", input: { file_path: "src/greet.js", old_string: "const greet = () => {\n  return 'hi';\n};\n", new_string: "const greet = (name) => {\n  return 'hello ' + name;\n};\n" } });
  ask(53, "Write the notes", { tool: "Write", input: { file_path: "docs/notes.md", content: "# Notes\n\n" + Array.from({ length: 12 }, (_, i) => "- item " + (i + 1)).join("\n") } });
  ask(54, "Open an issue", { tool: "mcp__github__create_issue", input: { owner: "you", repo: "example-app", title: "The greeting ignores the name", body: "Steps: call greet('Sam') and read what comes back." } });
  ask(55, "Run a command", { via: undefined, options: [yes, { n: 2, label: "Yes, and don't ask again for: node *", choice: "allow_task" }, { n: 3, label: "Yes, and switch to auto mode \u00b7 auto mode handles these prompts for you", choice: "allow_once" }, { n: 4, label: "No", choice: "deny" }] });
  T_.t55.items.push(asst("t55a", t0(0), [tool("t55k", "Bash", "node", { command: "node -e \"console.log(41+1)\"" }, "running")]));
  ask(57, "Look it up", { via: undefined, tool: "WebSearch", input: { query: "example-app remote server URL connect Claude Code", mode: "standard" }, options: [yes, { n: 2, label: "Yes, and don't ask again for Web Search commands in /home/you", choice: "allow_task" }, { n: 3, label: "No", choice: "deny" }] });
  ask(56, "Write a big file", { tool: "Write", input: { file_path: "data/sample.json", content: "x".repeat(4000) }, inputCut: true });
}
if (DEMO) { for (const k of Object.keys(T_)) delete T_[k]; Object.assign(T_, D.terminals); }
// BYX_FAKE_KINDS=1: a Copilot chat, a routed Claude chat and a Claude chat that cannot do Auto (see the header). Nothing changes without it.
const KINDS = process.env.BYX_FAKE_KINDS === "1" && !DEMO;
if (KINDS) {
  const kb = { cwd: "C:\\Users\\you\\byx", project: "byx", source: "ui", status: "idle", needs: null, failure: null, live: true, turns: 1, createdAt: t0(40), lastActiveAt: t0(3), permissionMode: "default", items: [user("k1", t0(4), "hello"), asst("k2", t0(3), [{ type: "text", text: "Hi." }])] };
  Object.assign(T_, {
    t31: { ...kb, id: "t31", name: "Copilot chat", title: "Copilot chat", account: "cop", picked: "auto", model: "gpt-6.2", pid: 4131, sid: "k31" },
    t32: { ...kb, id: "t32", name: "Routed chat", title: "Routed chat", account: "rt", model: "glm-5.3", pid: 4132, sid: "k32" },
    t33: { ...kb, id: "t33", name: "No Auto chat", title: "No Auto chat", account: "work", model: "claude-sonnet-5-5", pid: 4133, sid: "k33", noAuto: true },
  });
}
// BYX_FAKE_LIBRARY=big: the Library at a large Library (for screenshots of the page): 49 skills found in three accounts (most of
// them a vendor's family, attached nowhere), three projects with 100+ chats each, skills on everywhere, on a project and on single chats. Neutral names.
const BIG_LIB = process.env.BYX_FAKE_LIBRARY === "big";
const BIG_PROJECTS = [{ name: "byx", path: "C:\\work\\byx", branch: "main" }, { name: "web-shop", path: "C:\\work\\web-shop", branch: "main" }, { name: "docs-site", path: "C:\\work\\docs-site", branch: "main" }];
if (BIG_LIB) {
  const words = ["Fix the cart totals", "Tidy the header", "Release notes for 2.3", "Check the sign-in copy", "Speed up the search", "Sort the order list", "Add the export button", "Review the pricing page"];
  let n = 1000;
  for (const [proj, count] of [["byx", 135], ["web-shop", 110], ["docs-site", 104]]) for (let i = 0; i < count; i++) {
    const id = "t" + n++, path_ = BIG_PROJECTS.find((x) => x.name === proj).path;
    T_[id] = { id, name: words[i % words.length] + " " + (i + 1), cwd: path_, project: proj, account: "default", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: i < 2 ? "idle" : "stopped", needs: null, failure: null, live: i < 2, pid: i < 2 ? 5000 + n : null, turns: 2, sid: "s" + id, title: words[i % words.length] + " " + (i + 1), createdAt: t0(600 + i * 7), lastActiveAt: t0(60 + i * 7), items: [] };
  }
  const ACC = [{ kind: "user", root: ".claude" }, { kind: "user", root: ".claude-work" }, { kind: "user", root: ".claude-spare" }];
  const vendor = ["amazon-bedrock", "aws-ai-ml", "aws-amplify", "aws-app-monetization", "aws-auth", "aws-billing-and-cost-management", "aws-cdk", "aws-cdk-blocks", "aws-cloudformation", "aws-compute", "aws-containers", "aws-database", "aws-deployment", "aws-iam", "aws-investigation", "aws-messaging-and-streaming", "aws-networking", "aws-observability", "aws-sdk-js-v3-usage", "aws-serverless", "aws-storage", "launch-with-aws", "signing-in-to-aws"];
  const general = ["codebase-design", "diagnosing-bugs", "domain-modeling", "write-docs", "grill-handoff", "grilling", "handoff", "tidy-imports", "lint-fix", "resolving-merge-conflicts", "reverse-engineer-anything", "threat-model", "tldr", "ui-check", "spec-to-pr", "prototype", "tdd", "research", "writing-for-agents", "release-notes", "frontend-review"];
  const own = ["release-checklist", "test-helper", "web-shop-intake", "web-shop-triage", "docs-site-links"];
  const about = (id) => id.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()) + ": what it does, in one line, as its SKILL.md says it.";
  FAKE_LIB["/api/v2/skills"] = { ok: true, skills: [...vendor, ...general, ...own].slice(0, 49).map((id) => ({ id, name: id, description: about(id), sources: ACC })) };
  FAKE_LIB["/api/v2/attachments"] = { ok: true, data: {
    everywhere: [{ type: "skill", id: "tldr", mode: "on" }, { type: "skill", id: "spec-to-pr", mode: "on" }, { type: "skill", id: "handoff", mode: "on" }, { type: "skill", id: "grilling", mode: "on" }],
    "project:byx": [{ type: "skill", id: "ui-check", mode: "on" }, { type: "skill", id: "release-checklist", mode: "on" }, { type: "skill", id: "handoff", mode: "off" }],
    "project:web-shop": [{ type: "skill", id: "ui-check", mode: "on" }, { type: "skill", id: "web-shop-intake", mode: "on" }],
    "project:docs-site": [{ type: "skill", id: "ui-check", mode: "on" }],
    "chat:t1003": [{ type: "skill", id: "release-notes", mode: "on" }], "chat:t1140": [{ type: "skill", id: "release-notes", mode: "on" }],
  } };
}
const VOICE_LIB = require("../../../v2/voice.js"), VOICE_ON = !!(process.env.BYX_WHISPER_BIN || process.env.BYX_VOICE_MODEL || process.env.BYX_FAKE_VOICE_DIR);
const VOICE_LIVE = require("../../../v2/voice-live.js").createVoiceLive({ dataDir: process.env.BYX_FAKE_VOICE_DIR || path.join(require("os").tmpdir(), "byx-fake-voice"), log: (s) => console.log(s) });
const VOICE = VOICE_ON ? VOICE_LIB.createVoice({ dataDir: process.env.BYX_FAKE_VOICE_DIR || path.join(require("os").tmpdir(), "byx-fake-voice"), log: (s) => console.log(s) }) : null;
const MAX = 4, capacity = () => ({ running: Object.values(T_).filter((t) => t.live).length, max: MAX, tmux: true });
let orphans = CAP ? [{ name: "byx-t9", pid: 7001, id: "t9" }] : [];
const GUARD = DEMO ? {} : { t1: { phase: "choose", key: "five_hour@fake", kind: "five_hour", percent: 94, resetsAt: "", at: now, compacted: true, error: null } };
const accounts = DEMO ? D.accounts.map((a) => ({ name: a.id, loggedIn: true })) : [{ name: "default", loggedIn: true },{ name: "work", loggedIn: true }, { name: "spare", loggedIn: true }, ...(KINDS ? [{ name: "cop", loggedIn: true, modes: ["plan", "default"] }, { name: "rt", loggedIn: true, modes: ["plan", "acceptEdits", "default"] }] : [])];      // the real server lists each account's own modes (v2/terminal-bridge.js accountRows)
// BYX_FAKE_SERVERS=fleet (for screenshots of the Fleet page): SSH hosts as GET /api/servers sends them after checks (online with the system it found, offline with
// the reason, one never checked), sorted into two folders the way the machine tree saves them (lib/fleetTree.js: "f" a folder, "i" a machine placed in one).
const FLEET_SERVERS = [
  { alias: "studio-pc", status: { state: "offline", error: "Unreachable (timed out)", at: now - 180e3, since: now - 7200e3, fails: 4, lastOk: now - 9000e3 } },
  { alias: "studio-mac", status: null },
  { alias: "test-box", status: { state: "online", os: "linux", claude: { installed: true, version: "2.1.4" }, at: now - 180e3 } },
  { alias: "vm-host", status: { state: "online", os: "linux", claude: { installed: false }, at: now - 180e3 } },
  { alias: "build-box", status: { state: "online", os: "windows", claude: { installed: true, version: "2.1.4" }, at: now - 360e3 } },
  { alias: "old-nas", status: { state: "error", error: "could not tell what this host runs", at: now - 3600e3, lastOk: 0 } },
];
const FLEET_TREE = ["f\tf1\t\tLab", "f\tf2\t\tServers", "i\tssh:studio-pc\tf1", "i\tssh:studio-mac\tf1", "i\tssh:test-box\tf1", "i\tssh:vm-host\tf1", "i\tssh:build-box\tf2"];
const usageAll = DEMO ? [] : [{ id: "default", kind: "claude", name: "default", pct5h: 94, resetAt: now + 3600e3, pct7d: 40, meters: [], suggest: { from: "default", to: "work", fromPct: 94, toPct: 31, reason: "default is at 94% of its 5h limit; work has 69% free" } }, { id: "work", kind: "claude", name: "work", pct5h: 31, resetAt: now + 5 * 3600e3, pct7d: 20, meters: [] }, { id: "spare", kind: "claude", name: "spare", pct5h: 78, resetAt: now + 4 * 3600e3, pct7d: 55, meters: [] }];

// Server usage (v2/server-usage.js, the shapes of src/sysstats/types.ts): a fixed 8-core, 16 GiB Linux box, built from the fixed clock so every run draws the same page.
// GET /api/v2/server-usage answers with the snapshot and an hour of minute points; v2_server_usage_sub on:true is answered with one live push, 5 s later in the data's own time.
const GiB = 1024 ** 3, MiB = 1024 ** 2, wave = (i, a, b, p = 17) => Math.round((a + (b - a) * (0.5 + 0.5 * Math.sin(i / p * 6.283))) * 10) / 10;
const USAGE_CAPS = { cores: true, load: true, psi: true, memPressureLevel: false, disks: true, diskIo: true, net: true, allProcs: true, slice: true };
const PROCS = [["node", "byx", 38.2, 412 * MiB, "R", null], ["claude", "byx", 22.5, 655 * MiB, "S", "t6"], ["claude", "byx", 9.1, 590 * MiB, "S", "t2"], ["chromium", "byx", 7.4, 980 * MiB, "S", "t4"], ["postgres", "postgres", 4.2, 310 * MiB, "S", null],
  ["node", "byx", 3.8, 240 * MiB, "S", "t6"], ["claude", "byx", 2.1, 540 * MiB, "S", "t1"], ["dockerd", "root", 1.6, 120 * MiB, "S", null], ["systemd-journal", "root", 0.9, 64 * MiB, "S", null], ["tailscaled", "root", 0.8, 58 * MiB, "S", null],
  ["chromium", "byx", 0.7, 420 * MiB, "S", "t4"], ["bash", "byx", 0.4, 6 * MiB, "S", "t6"], ["sshd", "root", 0.2, 9 * MiB, "S", null], ["containerd", "root", 0.3, 72 * MiB, "S", null], ["redis-server", "redis", 0.3, 22 * MiB, "S", null],
  ["git", "byx", 0.2, 18 * MiB, "D", "t6"], ["tmux: server", "byx", 0.1, 11 * MiB, "S", null], ["cron", "root", 0, 3 * MiB, "S", null], ["nginx", "www-data", 0.1, 14 * MiB, "S", null], ["kworker/3:1", "root", 0.1, 0, "I", null]];
function usageSnap(t, k = 0) {
  const cores = [62, 18, 41, 9, 77, 23, 35, 92].map((p, i) => Math.min(100, Math.round(p + ((k * 7 + i * 3) % 5)) ));
  const pct = Math.round(cores.reduce((a, b) => a + b, 0) / cores.length * 10) / 10;
  return {
    t, host: { name: "byx", kernel: "6.1.0-example", cores: 8, model: "Example CPU", uptimeS: 3 * 86400 + 4 * 3600 + 12 * 60 + k * 5 },
    cpu: { pct, iowait: 2.4, steal: 0.3, cores }, load: [3.42, 2.91, 2.58],
    mem: { total: 16 * GiB, avail: 6.1 * GiB, used: 9.9 * GiB, buffers: 180 * MiB, cached: 4.2 * GiB, swapTotal: 2 * GiB, swapUsed: 310 * MiB },
    psi: { cpu: { some: [12.4, 9.8, 7.1] }, memory: { some: [1.2, 0.8, 0.4], full: [0.3, 0.2, 0.1] }, io: { some: [4.6, 3.1, 2.2], full: [1.9, 1.4, 0.9] } },
    disks: [{ mount: "/", fs: "ext4", total: 98 * GiB, used: 61 * GiB, avail: 32 * GiB, inodesPct: 18 }, { mount: "/home", fs: "ext4", total: 450 * GiB, used: 402 * GiB, avail: 25 * GiB, inodesPct: 41 }, { mount: "/var/lib/docker", fs: "xfs", total: 200 * GiB, used: 88 * GiB, avail: 112 * GiB, inodesPct: 6 }, { mount: "/boot/efi", fs: "vfat", total: 512 * MiB, used: 6 * MiB, avail: 506 * MiB, inodesPct: null }],
    diskIo: [{ dev: "nvme0n1", rBps: 2.4 * MiB, wBps: 8.7 * MiB, util: 23 }, { dev: "sda", rBps: 120 * 1024, wBps: 0, util: 1 }],
    net: { total: { rxBps: 1.8 * MiB, txBps: 420 * 1024 }, ifaces: [{ name: "ens4", rxBps: 1.7 * MiB, txBps: 400 * 1024, errs: 0, drops: 3 }, { name: "tailscale0", rxBps: 96 * 1024, txBps: 20 * 1024, errs: 0, drops: 0 }, { name: "docker0", rxBps: 0, txBps: 0, errs: 0, drops: 0 }] },
    procs: { count: 412, running: 5, top: PROCS.map(([comm, user, cpu, rss, state, term], i) => ({ pid: 1200 + i * 37, comm, user, cpu, rss: Math.round(rss), state, term })) },
    self: { cpu: 38.2, rss: 412 * MiB },
    terminals: [{ id: "t6", name: "Working", account: "default", cpu: 26.6, rss: 812 * MiB, procs: 6, memMax: 4 * GiB }, { id: "t2", name: "Approve a command", account: "spare", cpu: 9.1, rss: 590 * MiB, procs: 2, memMax: 4 * GiB }, { id: "t4", name: "Long chat", account: "work", cpu: 8.1, rss: 1.4 * GiB, procs: 9, memMax: null }],
    slice: { current: 3.1 * GiB, peak: 5.6 * GiB, high: 10 * GiB, max: 12 * GiB, swap: 120 * MiB, events: { high: 0, max: 0, oom: 1, oom_kill: 1 }, cpu: 44.1, psiMem: 0.6, psiCpu: 8.2 },
  };
}
const usageMinutes = () => Array.from({ length: 60 }, (_, i) => ({ t: now - (60 - i) * 60000, cpu: i === 23 ? null : wave(i, 18, 74), iowait: wave(i, 1, 5), load1: wave(i, 1.2, 4.1), memUsed: Math.round(wave(i, 8.6, 10.4, 40) * GiB), swapUsed: 300 * MiB,
  psiCpu: wave(i, 3, 15), psiMem: wave(i, 0, 2), psiIo: wave(i, 1, 6), rxBps: Math.round(wave(i, 0.2, 2.6, 9) * MiB), txBps: Math.round(wave(i, 0.1, 0.6, 11) * MiB), rBps: Math.round(wave(i, 0.5, 4, 13) * MiB), wBps: Math.round(wave(i, 2, 12, 7) * MiB),
  sliceMem: Math.round(wave(i, 2.2, 5.4, 30) * GiB), sliceCpu: wave(i, 10, 60) }));
const usageReply = () => ({ ok: true, supported: true, caps: USAGE_CAPS, now, snapshot: usageSnap(now, 11), history: { minute: usageMinutes(), live: Array.from({ length: 12 }, (_, k) => ({ ...usageSnap(now - (11 - k) * 5000, k), cpu: { ...usageSnap(0, k).cpu, pct: wave(k, 35, 58, 6) } })) } });

const statsOf = (t) => ({ ...(t.stats || { tokens: 63000, window: 200000, pct: 32, model: t.model, title: t.title, partial: false }), spend: spendOf(t.items, PRICES) });
const summary = (t) => { const { items, stats, noAuto, ...s } = t; return s; };
const MODES = ["plan", "acceptEdits", "auto", "default"];      // what the real server lists (v2/term-ops.js modesFor(false)): no bypass unless the host allows it
const clients = new Set(), subs = new Map();
let started = 0;      // the chats BYX_FAKE_START made
const bcast = (o) => { const s = JSON.stringify(o); for (const c of clients) if (c.readyState === 1) c.send(s); };
const toSubs = (id, o) => { for (const c of subs.get(id) || []) if (c.readyState === 1) c.send(JSON.stringify(o)); };
const setStatus = (t, status, extra = {}) => { Object.assign(t, { status, needs: null, failure: null, lastActiveAt: Date.now() }, extra); toSubs(t.id, { type: "v2_term_status", id: t.id, summary: summary(t) }); bcast({ type: "v2_term_state", id: t.id, status: t.status, needs: t.needs, failure: t.failure, turns: t.turns, name: t.name, project: t.project, ...(t.work ? { work: t.work, activity: t.activity } : {}) }); };
const upsert = (t, it) => { const i = t.items.findIndex((x) => x.id === it.id); if (i < 0) t.items.push(it); else t.items[i] = it; toSubs(t.id, { type: "v2_term_items", id: t.id, upserts: [it] }); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function runTurn(t, text) {
  setStatus(t, "running"); await wait(900);
  const id = "r" + Date.now(), words = ("You said: " + text + ". This is a replayed answer from the fake server, streamed in a few pieces so the transcript updates in place.").split(" ");
  for (let i = 3; i <= words.length; i += 3) { upsert(t, asst(id, Date.now(), [{ type: "text", text: words.slice(0, i).join(" ") }])); await wait(350); }
  upsert(t, { type: "turn_end", id: "te" + id, at: Date.now(), durationMs: 3200 }); setStatus(t, "idle");
}

// BYX_FAKE_MODELS=1 (test/v2-model-menu-browser.test.js): every account has a long model list, answered as v2/index.js answers v2_models. GET /fake/models-push
// sends the lists again (a newer one arriving while a picker is open) and, with ?id=&status=, a chat's change of state. Nothing changes without it.
const MODELS = process.env.BYX_FAKE_MODELS === "1";
// With BYX_FAKE_KINDS=1 the Copilot account "cop" answers with Auto and models by maker.
const COPILOT_IDS = { Claude: ["claude-sonnet-5.5", "claude-opus-5.5", "claude-haiku-5.5", "claude-fable-5.1", "claude-sonnet-5", "claude-opus-5"], GPT: ["gpt-6.2", "gpt-6.2-sol", "gpt-6.1", "gpt-6", "gpt-6-mini", "gpt-5.6"], Gemini: ["gemini-4-pro", "gemini-4-flash", "gemini-3-pro"], Other: ["mai-code-1"] };
const copilotList = (account) => ({ type: "v2_models", account, source: "tool", fetchedAt: now, defaults: [{ id: "auto", label: "Auto", section: "current" }],
  models: Object.entries(COPILOT_IDS).flatMap(([group, ids]) => ids.map((id) => ({ id, label: id === "gpt-6.2" ? "GPT-6.2" : id, group, section: "current" }))) });
const modelList = (account) => account === "cop" ? copilotList(account) : ({ type: "v2_models", account, source: "tool", fetchedAt: now,
  defaults: [["sonnet", "Sonnet 5.5"], ["fable", "Fable 5.2"], ["opus", "Opus 5.6"], ["haiku", "Haiku 5.5"]].map(([id, label]) => ({ id, label, section: "current" })),
  models: Array.from({ length: 24 }, (_, i) => ({ id: "claude-old-" + i, label: "Older model " + (i + 1), section: "older" })) });

const ws = new WebSocketServer({ noServer: true });
ws.on("connection", (c, req) => {
  const emptyChats = process.env.BYX_FAKE_CROSSTALK === "1" && !!req && req.url.includes("empty=1");      // crosstalk-fixture.js: the stub Desktop's first run has no chats
  clients.add(c); c.send(JSON.stringify({ type: "ver", v: "fake" }));
  c.send(JSON.stringify({ type: "sessions", sessions: [], folders: {} })); c.send(JSON.stringify({ type: "usage_all", accounts: usageAll }));
  c.on("close", () => { clients.delete(c); for (const s of subs.values()) s.delete(c); });
  const reply = (o) => { if (c.readyState === 1) c.send(JSON.stringify(o)); return true; };
  c.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (typeof m.type === "string" && m.type.startsWith("v2_web_")) { LB.handleWs(m, { reply, login: "fake", ws: c }); return; }
    const out = (o) => c.send(JSON.stringify({ ...o, ...(m.rid !== undefined ? { rid: m.rid } : {}) }));
    const t = T_[m.id], err = (error, code) => out({ type: "v2_term_error", id: m.id, op: String(m.type).slice(8), error, code });
    switch (m.type) {
      case "v2_term_list": return out({ type: "v2_term_list", terminals: emptyChats ? [] : Object.values(T_).map(summary), accounts, modes: MODES, ...(CAP ? { capacity: capacity() } : {}) });
      // BYX_FAKE_START=1: a new chat starts (test/v2-rightclick-new-chat-browser.test.js); a first message with FAILME in it gets the refusal below, as ever. Off by default: every start is refused.
      case "v2_term_create": if (process.env.BYX_FAKE_START === "1" && !String(m.text || "").includes("FAILME")) {
        const n = ++started, id = "t" + (40 + n), cwd = m.cwd || "C:\\Users\\you";
        const nt = { id, name: m.name || "New chat", cwd, project: /[\\/]byx$/.test(cwd) ? "byx" : null, account: m.account || "default", model: "claude-sonnet-5-5", permissionMode: m.permissionMode || "default", source: "ui", status: "idle", needs: null, failure: null, live: true, pid: 5000 + n, turns: 1, sid: "new" + n, title: m.text || null, createdAt: now, lastActiveAt: now, items: [user("nu" + n, now, m.text || "")] };
        T_[id] = nt; return out({ type: "v2_term_created", terminal: summary(nt), worktree: null });
      } else { const c = capacity(); if (c.running >= c.max) return err(fullMessage(c.running, c.max), "at_capacity"); return err("the fake server starts no new chats", "bad_request"); }
      case "v2_term_open": if (!t) return err("no such terminal", "no_such_terminal"); if (!subs.has(t.id)) subs.set(t.id, new Set()); subs.get(t.id).add(c);
        return out({ type: "v2_term_snapshot", id: t.id, summary: summary(t), items: t.items.slice(-(m.limit || 300)), truncatedBefore: t.id === "t4" && !DEMO ? 12 : 0, stats: statsOf(t) });
      case "v2_term_close": if (t && subs.has(t.id)) subs.get(t.id).delete(c); return;
      case "v2_term_agent_open": case "v2_term_agent_close": if (AGENTS) AGENTS.ws(c, m, out); return;
      case "v2_term_send": if (!t) return err("no such terminal", "no_such_terminal"); if (t.status === "needs_you") return err("answer the open question first", "busy"); if (t.status === "stopped") return err("terminal is not running", "not_running");
        out({ type: "v2_term_ack", id: t.id, op: "send" }); upsert(t, user("u" + Date.now(), Date.now(), m.text)); return runTurn(t, m.text);
      case "v2_term_interrupt": out({ type: "v2_term_ack", id: t.id, op: "interrupt" }); return setStatus(t, "idle");
      case "v2_term_answer": { const o = t && t.needs && t.needs.options.find((x) => x.n === m.n); if (!o) return err("that option is not on the screen", "not_offered");
        out({ type: "v2_term_ack", id: t.id, op: "answer", n: o.n }); setStatus(t, "running"); await wait(1500);
        const last = t.items[t.items.length - 1]; if (last && last.blocks) upsert(t, { ...last, blocks: last.blocks.map((b) => (b.type === "tool_use" ? { ...b, status: o.choice === "deny" ? "error" : "done", result: { text: o.choice === "deny" ? "The user denied this tool call." : "built in 105ms", isError: o.choice === "deny", decision: o.choice === "deny" ? "denied" : o.choice === "allow_task" ? "session" : "once" } } : b)) });
        return setStatus(t, "idle"); }
      case "v2_models": case "v2_models_refresh": if (DEMO) { const list = PAGES.models(m.account); if (list) out(list); return; } if (MODELS) out(modelList(m.account)); return;
      case "v2_server_usage_sub": if (m.on === true) setTimeout(() => reply({ type: "v2_server_usage", snapshot: usageSnap(now + 5000, 12) }), 200); return;
      case "v2_term_mode": {      // stop, resume in the new --permission-mode, ack (v2/term-restarts.js mode()); a chat whose Claude Code has no Auto stays where it was and says so
        if (!t) return err("no such terminal", "no_such_terminal"); if (!MODES.includes(m.mode)) return err("mode must be one of " + MODES.join(", "), "bad_request");
        if (t.status !== "idle" && t.status !== "stopped") return err("Claude is working. Wait for it to finish (or stop it), then change the mode.", "busy");
        await wait(300);
        if (t.noAuto && m.mode === "auto") return out({ type: "v2_term_ack", id: t.id, op: "mode", mode: t.permissionMode, restarted: true, notAvailable: true, wanted: "auto" });
        setStatus(t, "idle", { permissionMode: m.mode, live: true }); return out({ type: "v2_term_ack", id: t.id, op: "mode", mode: m.mode, restarted: true }); }
      case "v2_term_resume": out({ type: "v2_term_ack", id: t.id, op: "resume" }); return setStatus(t, "idle", { live: true, pid: 4999 });
      default: return;
    }
  });
});

const json = (res, code, o) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  // demo mode only: a Byx Desktop debug window (BYX_DESKTOP_DEMO_PORT) is on a Tauri origin, cross-origin to this server, so it gets the real engine's CORS answer
  // (security-headers.js applyCors; the app origins are local-auth.js TAURI_ORIGINS). Outside demo mode nothing changes.
  if (DEMO && DEMO_ORIGINS.includes(String(req.headers.origin || ""))) {
    const pre = req.method === "OPTIONS";
    applyCors(res, req.headers.origin, { preflight: pre, privateNetwork: pre && req.headers["access-control-request-private-network"] === "true" });
    if (pre) { res.writeHead(204); return res.end(); }
  }
  if (p === "/") { res.writeHead(302, { location: "/v2/" }); return res.end(); }
  if (LB.matchesAgent(p)) return LB.handleAgent(req, res, u, { sendJson: json });
  if (MODELS && p === "/fake/models-push") {
    const t = T_[u.searchParams.get("id")]; if (t) setStatus(t, u.searchParams.get("status") || t.status);
    for (const a of ["default", "work", "spare"]) bcast(modelList(a));
    return json(res, 200, { ok: true });
  }
  if (process.env.BYX_FAKE_CARDS === "1" && p === "/fake/cards-step") {
    const t = T_[u.searchParams.get("id")], step = u.searchParams.get("step"), run = u.searchParams.get("status") === "running";
    if (t && u.searchParams.get("text")) {      // a text after the job (its work is over), or that text emptied again
      upsert(t, asst("t859", now, [{ type: "text", text: u.searchParams.get("text") === "1" ? "Done." : "" }])); return json(res, 200, { ok: true });
    }
    if (t && u.searchParams.get("add")) {
      const last = t.items.find((x) => x.id === "t852"), n = last.blocks.length;
      upsert(t, { ...last, blocks: [...last.blocks.map((b) => (b.status === "running" ? { ...b, status: "done", result: { text: Array.from({ length: 60 }, (_x, k) => "line " + k).join("\n"), isError: false }, endedAt: b.startedAt + 1000 } : b)), { ...last.blocks[0], id: "t85s" + n, input: { command: "cat log-" + n }, status: "running", result: null, endedAt: undefined }] });
      return json(res, 200, { ok: true });
    }
    const it = t && t.items.find((x) => x.blocks && x.blocks.some((b) => b.id === step));
    if (!it) return json(res, 404, { ok: false, error: "no such step" });
    upsert(t, { ...it, blocks: it.blocks.map((b) => (b.id !== step ? b : { ...b, status: run ? "running" : "done", result: run ? null : { text: "ok", isError: false, decision: "once" }, endedAt: run ? undefined : b.startedAt + 4000 })) });
    return json(res, 200, { ok: true });
  }
  if (p === "/fake/browser-key") return json(res, 200, { key: LB.keyFor(u.searchParams.get("id") || "t4") });      // so a driver can speak as that chat's MCP server
  // Find Chrome browsers (src/accounts/chrome-browsers.ts), made-up names, the same answer for both data sets
  if (p === "/api/v2/logins/chrome-browsers" && req.method === "POST") return json(res, 200, { ok: true, accounts: [
    { id: DEMO && D.logins[0] ? D.logins[0].id : "default", state: "ok", browsers: [{ name: "device-a", os: "Windows", local: true, connectedAt: new Date(now - 3600e3).toISOString() }, { name: "device-b", os: "macOS", local: false, connectedAt: "" }] },
    { id: DEMO && D.logins[1] ? D.logins[1].id : "work", state: "none", browsers: [] }] });
  // Set up Chrome / Open Chrome (Byx Desktop), made-up profiles
  if (p === "/api/v2/logins/chrome-profile" && req.method === "POST") {
    let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { let m = {}; try { m = JSON.parse(b); } catch { /* empty */ }
      if (m.op === "list") return json(res, 200, { ok: true, code: "ok", profiles: [{ folder: "Profile 1", name: "Work", email: "you@example.com", extension: true }, { folder: "Default", name: "Person 1", email: "", extension: false }] });
      if (m.op === "save") return json(res, 200, { ok: true, name: m.folder === "Profile 1" ? "Work" : "Person 1" });
      return json(res, 200, { ok: true, ...(m.op === "open" ? { code: m.target && m.target !== "open" ? "opened" : "connected" } : {}) });
    });
    return;
  }
  // BYX_FAKE_DEMO=1: the README pictures (demo-data.js). Accounts, projects, the terminal list and the logins come from the demo set; there is no usage, limit or guard data anywhere.
  if (DEMO) {
    if (p.startsWith("/api/")) {
      let body = null; if (req.method === "POST" && p.startsWith("/api/v2/setup")) { let raw = ""; for await (const ch of req) raw += ch; try { body = JSON.parse(raw); } catch { body = {}; } }
      const a = PAGES.answer(req.method, p, u.searchParams, body); if (a) return json(res, a.status, a.body);
    }
    if (p === "/api/v2/accounts") return json(res, 200, { ok: true, accounts: D.accountsApi });
    if (p === "/api/hello") return json(res, 200, { ok: true, level: 2, minLevel: 1, version: require("../../../package.json").version, features: ["pairing"] });
    if (p === "/api/v2/settings" && req.method === "GET") return json(res, 200, { ok: true, settings: { accent: "#2bd373", sidebar: { projectColors: D.projects.map((x) => x.path + "=" + x.color) } } });
    if (p === "/api/projects") return json(res, 200, { projects: D.projects });
    if (p === "/api/v2/logins") return json(res, 200, { ok: true, accounts: D.logins, found: [], tools: { claude: { found: true }, copilot: { found: true }, codex: { found: true } } });
    if (p === "/api/v2/clis") return json(res, 200, { ok: true, os: "unix", clis: D.clis });
    if (p === "/api/v2/providers") return json(res, 200, { ok: true, at: now, accounts: {} });
    if (p === "/api/v2/server-usage") return json(res, 200, { ok: true, supported: false, caps: null, now, snapshot: null, history: { minute: [], live: [] } });
    if (p === "/api/terminals" && req.method === "GET") return json(res, 200, { ok: true, available: true, terminals: Object.values(T_).map((t) => ({ id: t.id, name: t.name, cwd: t.cwd, account: t.account, live: t.live, status: t.status, source: t.source, closedIdle: null })), outside: D.outside, projects: D.projects.map((x) => x.name), accounts: D.accounts.map((a) => a.id), accountStatus: D.accounts.map((a) => ({ name: a.id, loggedIn: true, email: a.who || "", expiresAt: null })), modes: [] });
  }
  // Voice input with the REAL v2/voice.js (whisper-cli), only when BYX_WHISPER_BIN, BYX_VOICE_MODEL or BYX_FAKE_VOICE_DIR is set (else these stay 404, as before).
  //   BYX_WHISPER_BIN=<whisper-cli> BYX_VOICE_MODEL=<ggml-base.en-q8_0.bin> [BYX_FAKE_VOICE_DIR=<data folder; default <tmp>/byx-fake-voice>]
  if (VOICE && p === "/api/v2/voice" && req.method === "GET") return json(res, 200, { ...VOICE.status(), ...VOICE_LIVE.status() });
  if (VOICE && p === "/api/v2/voice/live" && req.method === "POST") {
    const u = new URL(req.url, "http://x"), parts = []; for await (const ch of req) parts.push(ch);
    if (u.searchParams.get("end") === "1") return json(res, 200, VOICE_LIVE.end(u.searchParams.get("id") || ""));
    if (u.searchParams.get("warm") === "1") return json(res, 200, VOICE_LIVE.warm());
    const r = await VOICE_LIVE.push(u.searchParams.get("id") || "", Buffer.concat(parts), Number(u.searchParams.get("from")) || 0, u.searchParams.get("final") === "1");
    if (process.env.BYX_FAKE_VOICE_LOG) console.log("LIVELOG", Date.now(), JSON.stringify(r.text || r.code));
    return json(res, VOICE_LIB.httpStatusOf(r), r);
  }
  if (VOICE && p === "/api/v2/voice/setup" && req.method === "POST") { for await (const ch of req) void ch; return json(res, 200, VOICE.setup()); }
  if (VOICE && p === "/api/v2/voice/transcribe" && req.method === "POST") {
    const parts = []; let n = 0;
    for await (const ch of req) { n += ch.length; if (n > 4 * 1024 * 1024) { res.setHeader("Connection", "close"); return json(res, 413, { ok: false, code: "too_large", error: "That recording is too long. Keep it under 2 minutes." }); } parts.push(ch); }
    const r = await VOICE.transcribe(Buffer.concat(parts), { partial: /[?&]partial=1(&|$)/.test(req.url), prompt: new URL(req.url, "http://x").searchParams.get("prompt") || "" }); if (process.env.BYX_FAKE_VOICE_LOG) console.log("VOICELOG", req.url, ((Buffer.concat(parts).length - 44) / 32000).toFixed(2) + "s", JSON.stringify(r.text || r.code));
    return json(res, VOICE_LIB.httpStatusOf(r), r);
  }
  // Providers added in Settings (v2/custom-providers.js), kept in memory here. A key is accepted and never returned, like the real one.
  if (p === "/api/v2/custom-providers") {
    global.__prov = global.__prov || [];
    const view = () => global.__prov.map(({ key, ...r }) => ({ ...r, hasKey: !!key }));
    if (req.method === "GET") return json(res, 200, { ok: true, presets: [{ id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models" }, { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api", modelsUrl: "https://openrouter.ai/api/v1/models" }, { id: "local", label: "Local proxy or Ollama (this machine)", baseUrl: "http://127.0.0.1:4000", modelsUrl: "http://127.0.0.1:4000/v1/models", keyOptional: true }, { id: "custom", label: "Other (any Anthropic-compatible endpoint)", baseUrl: "", modelsUrl: "" }], providers: view() });
    let body = ""; for await (const ch of req) body += ch; const m = JSON.parse(body || "{}");
    if (m.op === "test") return json(res, 200, m.provider && m.provider.key === "bad" ? { ok: false, error: "the provider did not accept that key" } : { ok: true, count: 3, models: ["deepseek-chat", "deepseek-reasoner", "vendor/model-x"] });
    if (m.op === "save") { const o = m.provider, old = global.__prov.find((r) => r.id === o.id); const row = { ...o, color: old ? old.color : "#4fd1c5", key: o.key || (old && old.key) || "local" }; global.__prov = old ? global.__prov.map((r) => (r.id === o.id ? row : r)) : [...global.__prov, row]; return json(res, 200, { ok: true, provider: row, providers: view() }); }
    if (m.op === "remove") { global.__prov = global.__prov.filter((r) => r.id !== m.id); return json(res, 200, { ok: true, id: m.id, providers: view() }); }
    return json(res, 400, { ok: false, error: "bad op" });
  }
  // Files in chats (src/terminals/bridge/files.ts): an upload answers with an id of the real shape; a name with "slow" in it answers after 60 s (the chip stays "Uploading").
  if (p === "/api/v2/term-files" && req.method === "POST") {
    let n = 0; for await (const ch of req) n += ch.length;
    const name = String(u.searchParams.get("name") || "file").replace(/[^A-Za-z0-9._-]+/g, "_"), chat = String(u.searchParams.get("chat") || "new");
    const answer = () => json(res, 200, { ok: true, file: { id: chat + "/" + Date.now() + "-a1b2c3-" + name, name, size: n } });
    if (/slow/.test(name)) { setTimeout(answer, 60000).unref(); return; }
    return answer();
  }
  if (p === "/api/v2/term-files/remove") return json(res, 200, { ok: true });
  // The Files tab (v2/files.js, v2/file-changes.js): the same small made-up project for every chat, a few changed files and their diffs, so the tab and its diff view draw real rows.
  const FT = /^\/api\/v2\/term\/(t\d{1,8})\/(files|file|changes|diff)$/.exec(p);
  if (FT) {
    const D_ = (name) => ({ name, type: "dir", size: 0, mtime: t0(60) }), F_ = (name, size) => ({ name, type: "file", size, mtime: t0(30) });
    const TREE = { "": [D_("docs"), D_("server"), D_("web"), F_("AGENTS.md", 1180), F_("package.json", 4210), F_("README.md", 3020)], docs: [D_("adr"), F_("GLOSSARY.md", 2400)], "docs/adr": [F_("0001-tabs.md", 900)], server: [F_("server.js", 8800)],
      web: [D_("src"), F_("index.html", 640), F_("vite.config.js", 410)], "web/src": [D_("ui"), D_("lib"), F_("chat.css", 41200), F_("app.js", 30100)], "web/src/ui": [F_("phoneTabs.js", 9300), F_("panel.js", 12100)], "web/src/lib": [F_("icons.js", 7100)] };
    const CH = [{ path: "test/v2-phone-tabs.test.js", status: "A", add: 48, del: 0 }, { path: "web/src/chat.css", status: "M", add: 64, del: 31 }, { path: "web/src/lib/icons.js", status: "M", add: 6, del: 0 }, { path: "web/src/ui/phoneTabs.js", status: "M", add: 212, del: 88 }];
    const DIFF = "diff --git a/web/src/ui/phoneTabs.js b/web/src/ui/phoneTabs.js\nindex 1a2b3c4..5d6e7f8 100644\n--- a/web/src/ui/phoneTabs.js\n+++ b/web/src/ui/phoneTabs.js\n@@ -12,9 +12,14 @@ export function phoneTabs(v) {\n   const list = h(\"div\", {\n     class: \"ptabs-list\",\n     role: \"tablist\",\n   });\n-  const more = h(\"button\", { class: \"ptabs-more\" }, \"More\");\n-  row.append(list, more);\n+  const pin = h(\"div\", { class: \"ptabs-pin\" },\n+    allBtn, addBtn);\n+  row.append(list, pin);\n+  // the pinned count opens the Open chats sheet\n+  allBtn.addEventListener(\"click\", openAll);\n+  addBtn.title = \"Open another chat\";\n   return row;\n }\n \n@@ -40,6 +45,6 @@ function drawTab(t) {\n   const b = h(\"button\", { class: \"ptab\" });\n-  b.style.maxWidth = \"120px\";\n+  b.style.maxWidth = \"136px\";\n   return b;\n }\n";
    const rel = u.searchParams.get("path") || "";
    if (FT[2] === "files") return TREE[rel] ? json(res, 200, { ok: true, root: "byx", path: rel, entries: TREE[rel], truncated: false, broad: false }) : json(res, 404, { ok: false, error: "not found", code: "not_found" });
    if (FT[2] === "file") return json(res, 200, { ok: true, kind: "text", name: rel.split("/").pop(), size: 640, text: "// " + rel + "\nexport const example = true;\n" });
    if (FT[2] === "changes") return json(res, 200, { ok: true, git: true, branch: "feat/phone-tabs-redesign", head: true, files: CH, truncated: false });
    const e = CH.find((f) => f.path === rel); if (!e) return json(res, 404, { ok: false, error: "not found", code: "not_found" });
    return json(res, 200, { ok: true, path: rel, status: e.status, text: rel === "web/src/ui/phoneTabs.js" ? DIFF : "@@ -1,2 +1,3 @@\n line one\n+a new line\n line two\n", truncated: false });
  }
  if (p === "/api/v2/accounts") return json(res, 200, { ok: true, accounts: [{ id: "default", kind: "claude", color: "#8b7bff", default: true, who: "you@example.com" }, { id: "work", kind: "claude", color: "#5db8ff", default: false, who: "work@example.com" }, { id: "spare", kind: "claude", color: "#ff8fb1", default: false }, { id: "glm", kind: "glm", color: "#ff9d5c", default: false }, ...(KINDS ? [{ id: "cop", kind: "copilot", color: "#44cc88", default: false, who: "someone" }, { id: "rt", kind: "claude", color: "#e0a050", default: false, route: { provider: "Z.ai GLM", models: ["glm-5.3"] } }] : []), ...(global.__prov || []).map((r) => ({ id: r.id, kind: "api", color: r.color, default: false, label: r.label, models: r.models, modelList: r.modelList }))] });
  if (p === "/api/v2/settings") return json(res, 200, { ok: true, settings: { accent: "#2bd373", ...(global.__notify ? { notify: global.__notify } : {}), ...(process.env.BYX_FAKE_SERVERS === "fleet" ? { sidebar: { machineTree: FLEET_TREE } } : {}) } });
  if (BIG_LIB && p === "/api/projects") return json(res, 200, { projects: BIG_PROJECTS });
  if (p === "/api/projects") return json(res, 200, EMPTY ? { projects: [] } : { projects: [{ name: "byx", path: "C:\\Users\\you\\byx", branch: "main" }] });
  if (p === "/api/servers") return json(res, 200, { servers: process.env.BYX_FAKE_SERVERS === "1" ? [{ alias: "build-box" }, { alias: "lab-a" }, { alias: "lab-b" }] : process.env.BYX_FAKE_SERVERS === "fleet" ? FLEET_SERVERS : [] });      // BYX_FAKE_SERVERS=1: three SSH hosts (test/v2-drag-browser.test.js drags them); =fleet: the Fleet page's hosts, checked and not
  if (p === "/api/servers/detail") { const alias = new URL(req.url, "http://x").searchParams.get("alias"), sv = FLEET_SERVERS.find((x) => x.alias === alias); return json(res, sv ? 200 : 404, sv ? { ok: true, server: { host: alias + ".lan", user: "me" }, status: sv.status, history: [] } : { ok: false, error: "no such host" }); }
  if (p === "/api/servers/check" && req.method === "POST") return json(res, 200, { ok: true });
  // BYX_FAKE_LIBRARY=1: a filled Library (R15 screenshots): skills, MCP servers, agents, commands and prompts with neutral names. Off by default (parity shots unchanged).
  if ((process.env.BYX_FAKE_LIBRARY === "1" || BIG_LIB) && FAKE_LIB[p]) return json(res, 200, FAKE_LIB[p]);
  if (p === "/api/v2/attachments") return json(res, 200, { ok: true, data: {} });
  if (process.env.BYX_FAKE_SETUP_MAP && await require("./setup-map-fixture.js").handle(req, res, p, json, now)) return;      // BYX_FAKE_SETUP_MAP=1: the setup map's routes (My setup in the Library), off by default
  if (p === "/api/v2/skills") return json(res, 200, { ok: true, skills: [] });
  // The usage guard (terminal-guard.js): t1's account is at 94%, the chat is compacted, and the guard waits in phase `choose`.
  // Same shapes as the real GET /api/terminals (terminals, accounts, usage); the answer goes to the v2 swap route below with reason guard.
  if (p === "/api/terminals" && req.method === "GET") {
    // t5 is an old stopped terminal whose conversation was reopened in an ordinary terminal; one more session runs outside with no row at all.
    const rows = Object.values(T_).map((t) => ({ id: t.id, name: t.name, cwd: t.cwd, account: t.account, live: t.live, status: t.status, source: t.source, closedIdle: t.closedIdle || null, guard: GUARD[t.id] || null, outside: t.id === "t5" ? { pid: 5150, account: t.account, since: now - 3600e3 } : null }));
    const outside = EMPTY ? [] : [{ sid: "9a0f0c1e-0000-4000-8000-000000000001", pid: 6240, account: "work", cwd: "C:\\Users\\you\\byx", name: "byx-11", startedAt: now - 1800e3, entrypoint: "cli" }];
    const usage = [{ name: "default", percent: 94, ok: false, loggedIn: true }, { name: "work", percent: 31, ok: true, loggedIn: true }, { name: "spare", percent: 78, ok: true, loggedIn: true }];
    return json(res, 200, { ok: true, available: true, terminals: rows, outside, projects: ["byx"], accounts: ["default", "work", "spare"], accountStatus: [{ name: "default", loggedIn: true, email: "default@example.com", expiresAt: null }, { name: "work", loggedIn: true, email: "work@example.com", expiresAt: null }, { name: "spare", loggedIn: true, email: "spare@example.com", expiresAt: null }, { name: "glm", loggedIn: false, email: "", expiresAt: null }], usage: [...usage, { name: "glm", percent: null, ok: false, loggedIn: false }], stopAt: 93, modes: [], ...(CAP ? { orphans, capacity: capacity() } : {}) });      // glm: `claude auth status` has no login for an API key
  }
  if (p === "/api/terminals/kill-orphan" && req.method === "POST") { let body = ""; for await (const ch of req) body += ch; const name = (JSON.parse(body || "{}") || {}).name; const had = orphans.some((o) => o.name === name); orphans = orphans.filter((o) => o.name !== name); return json(res, had ? 200 : 404, had ? { ok: true } : { ok: false, error: "no such session" }); }
  if (p === "/api/v2/server-usage") return json(res, 200, usageReply());
  if (p === "/api/v2/push/status") return json(res, 200, { ok: true, publicKey: "x", subscriptions: 0, prefs: { needsYou: true, failed: true, review: true, anyFinish: false } });
  if (p === "/api/v2/providers") return json(res, 200, { ok: true, at: now, accounts: {      // the shape of v2/provider-usage.js
    glm: { kind: "glm", ok: true, login: "API key", plan: "GLM Coding Lite", limits: [{ label: "Weekly limit", pct: 19, resetAt: now + 26 * 3600e3 }, { label: "5-hour limit", pct: 0, resetAt: null }], tools: { used: 2, total: 100, resetAt: now + 12 * 86400e3 } },
    copilot: { kind: "copilot", ok: true, via: "gh", login: "someone", plan: "business", credits: { unlimited: false, entitlement: 50000, remaining: 22496, usedPct: 55.1, resetAt: now + 11 * 86400e3 } } } });
  const agentsOf = AGENTS && /^\/api\/v2\/term\/(t9[01])\/agents$/.exec(p);
  if (agentsOf) return json(res, 200, { ok: true, agents: AGENTS.list(agentsOf[1]) });
  if (AGENTS && p === "/fake/agents") { const { status, needs } = AGENTS.step(u.searchParams); setStatus(AGENTS.chat, status, { needs }); return json(res, 200, { ok: true }); }
  if (p === "/api/v2/term") return json(res, 200, { ok: true, terminals: Object.values(T_).map(summary), accounts });
  let m = /^\/api\/v2\/term\/(t\d+)\/transcript$/.exec(p);
  if (m && T_[m[1]]) { const t = T_[m[1]]; return json(res, 200, { ok: true, summary: summary(t), items: t.items, truncatedBefore: 0, stats: t.stats || null }); }
  m = /^\/api\/v2\/term\/(t\d+)\/swap$/.exec(p);
  if (m && req.method === "POST") {
    const t = T_[m[1]]; let body = ""; for await (const ch of req) body += ch; const parsed = JSON.parse(body || "{}"), to = parsed.to, guardAnswer = parsed.reason === "guard", g = GUARD[m[1]];
    if (!t) return json(res, 404, { ok: false, error: "no such terminal", code: "no_such_terminal" });
    if (guardAnswer) {                                                   // the usage guard's question: reason guard, to "" = stay
      if (!g || g.phase !== "choose") return json(res, 409, { ok: false, error: "this terminal is not waiting for an account choice", code: "no_prompt" });
      if (!to) { GUARD[t.id] = { ...g, phase: "declined" }; return json(res, 200, { ok: true, declined: true }); }
      if (to === t.account || !["work", "spare"].includes(to)) return json(res, 400, { ok: false, error: "pick a different account: " + to + " is the one that is nearly full", code: "bad_request" });
    }
    else if (["running", "needs_you", "starting"].includes(t.status)) return json(res, 409, { ok: false, error: "the terminal is " + t.status + "; swap when it is idle", code: "busy" });
    const from = t.account, step = (s, x) => bcast({ type: "v2_term_swap", id: t.id, step: s, from, to, ...x });
    for (const s of ["copying", "stopping", "resuming"]) { step(s); await wait(700); }
    t.account = to; if (guardAnswer) GUARD[t.id] = { ...g, phase: "moved", from, to }; const mk = { type: "swap", id: "swap-" + Date.now(), at: Date.now(), from, to }; upsert(t, mk); setStatus(t, t.status);
    step("done"); return json(res, 200, { ok: true, id: t.id, from, to, resumed: t.status !== "stopped", marker: mk });
  }
  // Settings, Security, Library and Memory: the shapes of the real answers (a fresh server), with made-up paths, so those screens draw here too (scripts/parity/shots.js)
  const HOME_ = "C:\\Users\\you";
  if (p === "/api/v2/security") return json(res, 200, { ok: true, unlock: { enabled: true, unlocked: true, until: now + 20 * 3600e3, methods: { totp: true, totpPending: false, passkey: true } },
    audit: [{ at: t0(1), kind: "unlock", what: "Unlocked with a code for 24 hours", who: "me@example.com", res: "ok" }, { at: t0(4), kind: "terminal", what: "closed t5 (idle 30 min)", who: "byx", res: "ok" }, { at: t0(9), kind: "access", what: "Sign-in from an unknown device or login", who: "100.9.9.9", res: "blocked" }, { at: t0(60), kind: "setup", what: "Passkey added: Phone (1 in total)", who: "me@example.com", res: "ok" }],
    checklist: [{ id: "agents", title: "Terminals are stopped", note: "Done by the panic switch. Terminals can be resumed later." }, { id: "unlock", title: "Every unlocked device is locked again", note: "Done by the panic switch. Everyone has to unlock again." }, { id: "network", title: "Take Byx off the network", note: "On the host: remove the tailscale serve entries (tailscale serve reset) and stop the Byx process." }, { id: "keys", title: "Rotate keys the host could read", note: "GitHub token (gh auth), any API keys in project .env files, and SSH keys in ~/.ssh." }],
    panicReady: true, about: { startedAt: t0(120) } });
  if (p === "/api/local/ws-ticket") return json(res, 200, { ok: true, ticket: "fake-ticket" });      // Byx Desktop's console (a page given window.__BYX_DESKTOP__) asks for a socket ticket first
  if (process.env.BYX_FAKE_CROSSTALK === "1" && require("./crosstalk-fixture.js").handle(req, res, p, u, json)) return;      // BYX_FAKE_CROSSTALK=1: Settings > Crosstalk and the first run's card (off by default)
  if (process.env.BYX_FAKE_SETUP_STEP && require("./setup-step-fixture.js").handle(req, res, p, u, json)) return;      // BYX_FAKE_SETUP_STEP=1: /api/v2/setup for the "Scan my setup" step (off by default)
  if (p === "/api/v2/clis") return json(res, 200, { ok: true, os: "unix", clis: [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: false, version: null }, { kind: "copilot", found: true, version: "0.0.354" }] });
  if (p === "/api/v2/logins") return json(res, 200, { ok: true, chromeSetup: true, accounts: [{ id: "default", kind: "claude", label: "Claude", color: "#8b7bff", default: true, source: "builtin", folder: HOME_ + "\\.claude", removable: false, signedIn: true, who: "you@example.com", org: "Personal", sameAs: [] }, { id: "work", kind: "claude", label: "work", color: "#5db8ff", default: false, source: "file", folder: HOME_ + "\\.claude-work", removable: true, signedIn: true, who: "work@example.com", org: "Example Co", sameAs: [{ id: "spare", label: "spare" }] }, { id: "spare", kind: "claude", label: "spare", color: "#ff8fb1", default: false, source: "file", folder: HOME_ + "\\.claude-spare", removable: true, signedIn: true, who: "work@example.com", org: "Example Co", sameAs: [{ id: "work", label: "work" }] }, { id: "copilot", kind: "copilot", label: "GitHub Copilot", color: "#cb6adc", default: false, source: "builtin", folder: HOME_ + "\\.copilot", removable: false, signedIn: null, who: "", org: "", sameAs: [] }, { id: "codex", kind: "codex", label: "OpenAI Codex", color: "#af6adc", default: false, source: "builtin", folder: HOME_ + "\\.codex", removable: false, signedIn: false, who: "", org: "", sameAs: [] }],
    found: [{ kind: "claude", folder: HOME_ + "\\.claude-side", name: ".claude-side", label: "side", signedIn: true, who: "side@example.com", org: "", sameAs: [] }, { kind: "claude", folder: HOME_ + "\\.claude-old", name: ".claude-old", label: "old", signedIn: false, who: "", org: "", sameAs: [] }, { kind: "codex", folder: HOME_ + "\\.codex-work", name: ".codex-work", label: "work", signedIn: true, who: "", org: "", sameAs: [] }],
    tools: { claude: { found: true }, copilot: { found: true }, codex: { found: false, error: "codex executable not found (npm i -g @openai/codex, or set BYX_CODEX_BIN)" } } });
  if (p === "/api/v2/shared") return json(res, 200, { ok: true, enabled: false, items: { instructions: true, skills: true, commands: true, agents: true, mcp: true }, dir: HOME_ + "\\.byx\\shared", sources: { instructions: false, skills: 0, commands: 0, agents: 0 }, instructions: "",
    accounts: [{ id: "default", label: "Claude", kind: "claude", folder: HOME_ + "\\.claude", rows: [] }, { id: "work", label: "work", kind: "claude", folder: HOME_ + "\\.claude-work", rows: [] }], mcp: { file: HOME_ + "\\.byx\\mcp.json", servers: [] } });
  if (process.env.BYX_FAKE_SETUP_EDITOR === "1" && await require("./setup-editor-fixture.js").handle(req, res, u, json)) return;      // the Library's editor: a small store (setup-editor-fixture.js). Off by default.
  if (p === "/api/v2/mcp") return json(res, 200, { ok: true, file: HOME_ + "\\.byx\\mcp.json", servers: [] });
  if (p === "/api/v2/prompts") return json(res, 200, { ok: true, prompts: [] });
  if (p === "/api/v2/changelog") return json(res, 200, { ok: true, generatedAt: null, entries: [] });
  if (p === "/api/hello") return json(res, 200, { ok: true, level: 2, minLevel: 1, version: "1.3.0", features: ["pairing"] });      // the engine's hello (src/protocol.ts): Settings › Updates shows its version
  // BYX_FAKE_MEMORY=1: a small memory store for looking at the Memory screen (R16, concept #memory): three hubs, a few notes, a history. Off by default.
  if (process.env.BYX_FAKE_MEMORY === "1" && p.startsWith("/api/v2/claude-memory")) {
    const qs = new URL(req.url, "http://x").searchParams;
    const NOTES = {
      "-home-you-projects-web-shop": [["MEMORY.md", "Index", "", "", 30, true], ["invoice-numbers.md", "Invoice numbers", "Invoice numbers never reuse; a refund gets its own credit note.", "project", 25], ["release-checklist.md", "Release checklist", "What to check before a release goes out.", "reference", 60 * 26], ["test-box.md", "Test box", "How to run the tests on Linux.", "reference", 60 * 72], ["tone.md", "Tone of the copy", "Short sentences, plain words, no jargon.", "feedback", 60 * 50]],
      "-home-you-projects-docs-site": [["MEMORY.md", "Index", "", "", 300, true], ["link-checker.md", "Link checker", "Runs on every PR; external links are checked nightly.", "project", 300]],
      "-home-you": [["MEMORY.md", "Index", "", "", 900, true], ["working-rules.md", "Working rules", "Finish one step at a time; verify before saying done.", "feedback", 900]],
    };
    const TITLE = { "-home-you-projects-web-shop": "web-shop", "-home-you-projects-docs-site": "docs-site", "-home-you": "Home folder (sessions started in your home folder)" };
    const noteOf = (hub, f) => (NOTES[hub] || []).find((n) => n[0] === f);
    const TEXT = "---\nname: Invoice numbers\ndescription: Invoice numbers never reuse; a refund gets its own credit note.\nmetadata:\n  type: project\n---\n\nInvoice numbers never reuse.\nA refund gets its own credit note number.\n\nWhy: the accountant matches every number once.\nHow to apply: never reset the counter, also not in tests against the real shop.\n";
    if (p === "/api/v2/claude-memory") return json(res, 200, { ok: true, available: true, head: "a1b2c3d", hubs: Object.keys(NOTES).map((id) => ({ id, title: TITLE[id], notes: NOTES[id].length, updatedAt: t0(Math.min(...NOTES[id].map((n) => n[4]))) })) });
    if (p === "/api/v2/claude-memory/notes") { const hub = qs.get("hub"); return json(res, 200, { ok: true, hub: { id: hub, title: TITLE[hub] }, notes: (NOTES[hub] || []).map(([file, name, description, type, ago, index]) => ({ file, name, description, type, size: 400, updatedAt: t0(ago), index: !!index })) }); }
    if (p === "/api/v2/claude-memory/note" && req.method === "POST") { let b = ""; for await (const ch of req) b += ch; const o = JSON.parse(b || "{}"); return o.base === "STALE" ? json(res, 409, { ok: false, error: "this note changed since you opened it", current: "NEW" }) : json(res, 200, { ok: true, hash: "H2", committed: true }); }
    if (p === "/api/v2/claude-memory/note") { const n = noteOf(qs.get("hub"), qs.get("file")) || ["x.md", "x", "", "", 1]; const text = n[0] === "invoice-numbers.md" ? (qs.get("commit") === "b2c3d4e" ? TEXT.replace("A refund gets its own credit note number.", "Gaps are fine after a refund.") : TEXT) : "---\nname: " + n[1] + "\ndescription: " + n[2] + "\n---\n\n" + n[2] + "\n"; return json(res, 200, { ok: true, file: n[0], text, hash: "H1", updatedAt: t0(n[4]) }); }
    if (p === "/api/v2/claude-memory/history") return json(res, 200, { ok: true, history: [{ commit: "a1b2c3d", at: t0(25), who: "work", subject: "memory: edit web-shop/invoice-numbers.md" }, { commit: "b2c3d4e", at: t0(60 * 11), who: "you", subject: "memory: edit web-shop/invoice-numbers.md" }, { commit: "c3d4e5f", at: t0(60 * 72), who: "you", subject: "memory: add web-shop/invoice-numbers.md" }] });
    if (p === "/api/v2/claude-memory/search") return json(res, 200, { ok: true, hits: [{ hub: "-home-you-projects-web-shop", title: "web-shop", file: "invoice-numbers.md", name: "Invoice numbers", description: "Invoice numbers never reuse." }] });
  }
  if (p === "/api/v2/claude-memory") return json(res, 200, { ok: true, available: false, head: "", hubs: [] });
  if (p === "/api/library") return json(res, 200, { ok: true, root: HOME_ + "\\lib", exists: false, installed: false, counts: {}, items: [] });
  if (p === "/api/stepup") return json(res, 200, { ok: true, enabled: false, unlocked: true, csrf: "" });      // no second factor here
  if (p === "/api/v2/earlier-chats") return json(res, 200, { ok: true, chats: [] });
  // R19: one earlier chat and one synced record, read by id only (the lists stay empty, so the sidebar and Fleet draw as before): #/earlier/demo-earlier, #/synced/<id>
  const DEMO_MSGS = [{ role: "user", content: "how should the inbox decide which project a message belongs to" },
    { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "Read", arguments: { file_path: "notes/routing.md" } }] }, { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "(notes)" }] },
    { role: "assistant", content: [{ type: "text", text: "Use a short description and a few keywords per project. A message that matches one project well goes there; anything unclear waits for you to pick." }] }];
  if (p === "/api/v2/earlier-chats/demo-earlier") return json(res, 200, { ok: true, chat: { id: "demo-earlier", name: "Inbox routing rules", cwd: "/home/you/projects/notes", model: "claude-opus", at: t0(60 * 24 * 40), messages: DEMO_MSGS, truncated: false } });
  if (p === "/api/v2/synced/record") return json(res, 200, { ok: true, chat: { deviceId: "desk-pc-01", deviceName: "Desk PC", paired: true, cli: "claude", sid: "4f2a0000-0000-4000-8000-000000000001", name: "Top bar and window buttons", title: "Top bar and window buttons", cwd: "/home/you/projects/demo-app", model: "claude-opus", lastActiveAt: t0(120), ended: false, messages: DEMO_MSGS, truncated: true } });
  if (p === "/fake/reset" && CAP) { orphans = [{ name: "byx-t9", pid: 7001, id: "t9" }]; return json(res, 200, { ok: true }); }      // a driver checking several widths puts the orphan back
  if (p.startsWith("/v2/") || p.startsWith("/vendor/") || p.startsWith("/fonts/") || /^\/(icon\.svg|icon-\d+\.png|apple-touch-icon\.png|brand\/[\w.-]+\.svg)$/.test(p)) {
    const file = path.normalize(path.join(ROOT, p === "/v2/" ? "v2/index.html" : p));
    if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isFile()) { res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" }); return fs.createReadStream(file).pipe(res); }
  }
  res.writeHead(404); res.end("not found");
});
// R21 (spec 6.16): BYX_FAKE_EMPTY=1 draws the empty states (no chats, no projects, nothing in Fleet); BYX_FAKE_NOWS=1 refuses the /ws socket, so the
// "Not connected to the server" banner shows over every screen.
const EMPTY = process.env.BYX_FAKE_EMPTY === "1";
if (EMPTY) for (const k of Object.keys(T_)) delete T_[k];
server.on("upgrade", (req, sock, head) => {
  const p = new URL(req.url, "http://x").pathname;
  if (process.env.BYX_FAKE_NOWS === "1" && p === "/ws") { sock.destroy(); return; }
  if (p === "/ws") ws.handleUpgrade(req, sock, head, (c) => ws.emit("connection", c, req));
  else if (p === "/term-ws") ws.handleUpgrade(req, sock, head, (c) => { const screen = DEMO && D.screens[new URL(req.url, "http://x").searchParams.get("id")]; c.send(JSON.stringify({ type: "hello" })); c.send(JSON.stringify({ type: "out", data: screen || "\x1b[2mfake terminal: no process behind this screen\x1b[0m\r\n$ " })); c.on("message", (raw) => { const m = screen ? JSON.parse(String(raw)) : {}; if (m.type === "resize" && m.cols > 20) c.send(JSON.stringify({ type: "out", data: "\x1b[2J\x1b[3J\x1b[H" + require("./demo-screen.js").fit(screen, m.cols) })); }); });
  else sock.destroy();
});
server.listen(PORT, "127.0.0.1", () => console.log("fake Byx on http://127.0.0.1:" + PORT + "/v2/"));
