// OpenAI Codex CLI: rollout lines -> hook-style events (codex-events.js) and -> chat items (v2/codex-transcript.js), and its approval screens through v2/dialog.js.
// The rollout lines are written by hand from the public descriptions of the format and the open-source codex-rs sources (codex-cli 0.171); no Codex login was available to capture a live one.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { createNormalizer, toolLabel } = require("../v2/codex-transcript");
const { createTranslator, modeOf } = require("../server/codex-events");
const { parseScreen } = require("../v2/dialog");
const { classify } = require("../v2/raw-dialog");

let n = 0;
const L = (type, payload, ts) => JSON.stringify({ timestamp: ts || "2026-11-22T10:00:" + String(10 + (n++ % 40)).padStart(2, "0") + ".000Z", type, payload }) + "\n";
const ev = (type, p) => L("event_msg", { type, ...p });
const item = (type, p) => L("response_item", { type, ...p });
const msg = (role, ...texts) => item("message", { role, content: texts.map((t) => ({ type: role === "assistant" ? "output_text" : "input_text", text: t })) });
const proj = (i) => ({ type: i.type, role: i.role, blocks: (i.blocks || []).map((b) => b.type + (b.status ? "/" + b.status : "")) });

const SESSION = [
  L("session_meta", { id: "5973b6c0-94b8-487b-a530-2aeb6098ae0e", cwd: "C:\\work\\demo", cli_version: "0.171.0", base_instructions: { text: "x".repeat(2000) } }),
  L("turn_context", { model: "gpt-5-codex", approval_policy: "on-request", sandbox_policy: { type: "workspace-write" } }),
  msg("developer", "<permissions instructions>…</permissions instructions>"),
  msg("user", "# AGENTS.md instructions for C:\\work\\demo\n\n<INSTRUCTIONS>be brief</INSTRUCTIONS>"),
  msg("user", "<environment_context>\n  <cwd>C:\\work\\demo</cwd>\n</environment_context>"),
  ev("task_started", { turn_id: "turn-1", model_context_window: 258400 }),
  msg("user", "list the files"),
  ev("user_message", { message: "list the files" }),                       // a mirror: must not show twice
  item("reasoning", { summary: [{ type: "summary_text", text: "Need a directory listing." }], encrypted_content: "gAAA" }),
  item("reasoning", { summary: [], encrypted_content: "gBBB" }),                // nothing to show
  msg("assistant", "Looking."),
  item("function_call", { name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "ls -la"], workdir: "C:\\work\\demo" }), call_id: "call_1" }),
  item("function_call_output", { call_id: "call_1", output: JSON.stringify({ output: "a.txt\nb.txt\n", metadata: { exit_code: 0, duration_seconds: 0.1 } }) }),
  item("custom_tool_call", { name: "apply_patch", input: "*** Begin Patch\n*** Update File: src/hello.js\n@@\n-a\n+b\n*** End Patch", call_id: "call_2", status: "completed" }),
  item("custom_tool_call_output", { call_id: "call_2", output: "Success. Updated the following files:\nM src/hello.js\n" }),
  item("function_call", { name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "false"] }), call_id: "call_3" }),
  item("function_call_output", { call_id: "call_3", output: JSON.stringify({ output: "boom", metadata: { exit_code: 1 } }) }),
  msg("assistant", "Two files, patched."),
  ev("token_count", { info: { total_token_usage: { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 90, reasoning_output_tokens: 10, total_tokens: 1290 }, last_token_usage: { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 90, total_tokens: 1290 }, model_context_window: 258400 }, rate_limits: null }),
  ev("task_complete", { turn_id: "turn-1", last_agent_message: "Two files, patched.", duration_ms: 4200 }),
].join("");

test("a Codex command given as an argv array: only [shell, -c, script] is cut to the script; any other list, longer ones too, is shown whole", () => {
  const label = (command) => toolLabel("shell", { command });
  assert.equal(label(["bash", "-lc", "ls -la"]), "ls -la");
  assert.equal(label(["bash", "-lc", "ls \"$1\"", "sh", "/tmp"]), "bash -lc ls \"$1\" sh /tmp");
  assert.equal(label(["git", "commit", "-m", "two words"]), "git commit -m two words");
  const x = createNormalizer(); x.push(item("function_call", { name: "shell", arguments: JSON.stringify({ command: ["rg", "-n", "--glob", "*.ts", "argv"] }), call_id: "c9" }));
  assert.equal(x.items()[0].blocks[0].label, "rg -n --glob *.ts argv");
});
test("codex transcript: typed text, replies, thinking and tools become chat items; injected context and mirrors are dropped", () => {
  const x = createNormalizer(); x.push(SESSION);
  assert.deepEqual(x.items().map(proj), [
    { type: "message", role: "user", blocks: ["text"] },
    { type: "message", role: "assistant", blocks: ["thinking"] },
    { type: "message", role: "assistant", blocks: ["text"] },
    { type: "message", role: "assistant", blocks: ["tool_use/done"] },
    { type: "message", role: "assistant", blocks: ["tool_use/done"] },
    { type: "message", role: "assistant", blocks: ["tool_use/error"] },
    { type: "message", role: "assistant", blocks: ["text"] },
    { type: "turn_end", role: undefined, blocks: [] },
  ]);
  const it = x.items();
  assert.equal(it[0].blocks[0].text, "list the files");
  assert.equal(it[3].blocks[0].label, "ls -la", "a shell call is labelled by its command, not by bash -lc");
  assert.equal(it[3].blocks[0].result.text, "a.txt\nb.txt\n", "an older JSON-string output is unwrapped");
  assert.equal(it[4].blocks[0].label, "hello.js"); assert.equal(it[4].blocks[0].name, "apply_patch");
  assert.equal(it[5].blocks[0].result.isError, true, "a non-zero exit code is an error");
  assert.equal(it[7].durationMs, 4200); assert.equal(it[3].model, "gpt-5-codex");
});

test("codex transcript: context comes from token_count; an interrupted turn closes its running tools; unknown records and bad lines are skipped", () => {
  const x = createNormalizer();
  x.push(SESSION);
  let u = x.usage(); assert.equal(u.tokens, 1290); assert.equal(u.window, 258400); assert.equal(u.pct, 0); assert.equal(u.model, "gpt-5-codex"); assert.deepEqual(u.session, { input: 1200, cached: 800, output: 90 });
  assert.equal(u.usd, undefined, "a ChatGPT plan has no per-token price");
  x.push(msg("user", "now sleep") + item("function_call", { name: "shell", arguments: "{\"command\":\"sleep 99\"}", call_id: "c9" }));
  assert.equal(x.items().at(-1).blocks[0].status, "running"); assert.equal(x.items().at(-1).blocks[0].label, "sleep 99");
  x.push(ev("turn_aborted", { turn_id: "t2", reason: "interrupted" }));
  assert.equal(x.items().at(-1).blocks[0].status, "error"); assert.equal(x.items().at(-1).blocks[0].result.text, "Interrupted");
  x.push("not json\n" + L("world_state", { a: 1 }) + L("some_future_record", {}) + item("some_future_item", {}));
  assert.equal(x.errors, 1);
  x.push(ev("token_count", { info: { last_token_usage: { total_tokens: 129200 }, model_context_window: 258400 } }));
  assert.equal(x.usage().pct, 50);
});

test("codex transcript: rate_limits in token_count become the account's usage windows (read locally, no network); a reply without them keeps the last ones", () => {
  const x = createNormalizer();
  x.push(SESSION); assert.equal(x.usage().limits, null, "rate_limits null: no windows yet");
  // newer Codex: resets_at in unix seconds
  x.push(L("event_msg", { type: "token_count", info: null, rate_limits: { primary: { used_percent: 42.4, window_minutes: 300, resets_at: 1795010400 }, secondary: { used_percent: 7, window_minutes: 10080, resets_at: 1795500000 }, plan_type: "plus" } }, "2026-11-22T10:01:00.000Z"));
  assert.deepEqual(x.usage().limits, [
    { key: "primary", minutes: 300, pct: 42, resetAt: 1795010400000, at: Date.parse("2026-11-22T10:01:00.000Z") },
    { key: "secondary", minutes: 10080, pct: 7, resetAt: 1795500000000, at: Date.parse("2026-11-22T10:01:00.000Z") },
  ]);
  x.push(ev("token_count", { info: { last_token_usage: { total_tokens: 10 } }, rate_limits: null }));
  assert.equal(x.usage().limits.length, 2, "a reply without rate limits keeps the last ones");
  // older Codex: resets_in_seconds, counted from the event's own time
  x.push(L("event_msg", { type: "token_count", rate_limits: { primary: { used_percent: 90, window_minutes: 300, resets_in_seconds: 600 }, secondary: { used_percent: "x" } } }, "2026-11-22T11:00:00.000Z"));
  assert.deepEqual(x.usage().limits, [{ key: "primary", minutes: 300, pct: 90, resetAt: Date.parse("2026-11-22T11:10:00.000Z"), at: Date.parse("2026-11-22T11:00:00.000Z") }], "a window with no number is left out");
});

test("codex transcript: chunks may split a line or a multibyte character; push returns only what changed; reset starts over", () => {
  const x = createNormalizer(), body = Buffer.from(msg("assistant", "héllo wörld ✓")), out = [];
  for (let i = 0; i < body.length; i += 7) out.push(...x.push(body.subarray(i, i + 7)));
  assert.equal(x.items().length, 1); assert.equal(x.items()[0].blocks[0].text, "héllo wörld ✓"); assert.ok(out.length >= 1);
  x.reset(); assert.deepEqual(x.items(), []);
  assert.deepEqual(x.push(msg("user", "## My request for Codex:\nfix it")).map((i) => i.blocks[0].text), ["fix it"], "the request marker is stripped");
});

test("codex tool labels", () => {
  assert.equal(toolLabel("shell", { command: "git status" }), "git status");
  assert.equal(toolLabel("exec_command", { cmd: "npm test" }), "npm test");
  assert.equal(toolLabel("shell", { command: ["powershell", "-Command", "Get-ChildItem"] }), "Get-ChildItem");
  assert.equal(toolLabel("apply_patch", { input: "*** Add File: docs/a.md\n+x" }), "a.md");
  assert.equal(toolLabel("update_plan", {}), "plan"); assert.equal(toolLabel("web_search", { query: "node 24" }), "node 24");
});

test("codex events: session start, model and mode, a turn's start and end, abort and failure become hook events", () => {
  const tr = createTranslator(), k = (line) => tr.push(line.trim()).map((e) => e.hook_event_name + (e.model ? ":" + e.model : "") + (e.permission_mode ? "@" + e.permission_mode : ""));
  const lines = SESSION.split("\n").filter(Boolean).map((l) => l + "\n"), out = lines.flatMap(k);
  assert.deepEqual(out, ["SessionStart", "ModeChange@default", "ModelRunning:gpt-5-codex@default", "UserPromptSubmit@default", "PromptText@default", "Stop@default"]);
  const stop = tr.push(ev("task_complete", { last_agent_message: "ok" }).trim())[0]; assert.equal(stop.last_assistant_message, "ok");
  assert.deepEqual(k(ev("turn_aborted", { reason: "interrupted" })), ["Abort@default"]);
  const fail = tr.push(ev("task_complete", { turn_id: "t3", error: { message: "usage limit reached" } }).trim())[0];
  assert.equal(fail.hook_event_name, "StopFailure"); assert.match(fail.error_details, /usage limit/);
  assert.deepEqual(tr.push("nonsense"), []); assert.deepEqual(tr.push(L("event_msg", { type: "token_count" }).trim()), []);
  const sid = createTranslator().push(SESSION.split("\n")[0])[0]; assert.equal(sid.session_id, "5973b6c0-94b8-487b-a530-2aeb6098ae0e");
  const fallback = createTranslator(); fallback.push(msg("assistant", "the answer").trim()); fallback.push(ev("task_started", {}).trim());
  fallback.push(msg("assistant", "late answer").trim()); assert.equal(fallback.push(ev("task_complete", {}).trim())[0].last_assistant_message, "late answer", "no last_agent_message: the last assistant text");
});

test("codex events: the mode follows the sandbox and approval policy", () => {
  assert.equal(modeOf("never", { type: "danger-full-access" }), "bypassPermissions"); assert.equal(modeOf("on-request", "read-only"), "plan");
  assert.equal(modeOf("on-request", { type: "workspace-write", writable_roots: [] }), "default"); assert.equal(modeOf("untrusted", { type: "workspace_write" }), "default");
  assert.equal(modeOf(undefined, undefined), null);
});

const screen = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "codex-term", name), "utf8").split(/\r?\n/);

test("codex screens: the approval overlay reads as a permission dialog, with the command in the question and Yes / always / No as choices", () => {
  const d = parseScreen(screen("approval-exec.txt"));
  assert.equal(d.kind, "permission"); assert.equal(d.cursor, 1);
  assert.match(d.question, /^Would you like to run the following command\?/); assert.match(d.question, /npm install left-pad/);
  assert.deepEqual(d.options.map((o) => classify(o.label)), ["allow_once", "allow_task", "deny"]);
  assert.match(d.options[2].label, /No, and tell Codex what to do differently/);
  const p = parseScreen(screen("approval-patch.txt")); assert.equal(p.kind, "permission"); assert.match(p.question, /make the following edits\? · .*hello\.js/);
});

test("codex screens: the sign-in screen is not a dialog the chat answers; an idle or working screen is not a dialog either", () => {
  assert.equal(parseScreen(screen("idle.txt")), null); assert.equal(parseScreen(screen("working.txt")), null);
  const s = parseScreen(screen("signin.txt")); assert.ok(!s || s.kind !== "permission" || !s.options.some((o) => /^yes/i.test(o.label)), "nothing there to approve");
});

test("codex transcript: an input_image item in a tool's output (a data: URL) is saved through the image option and named on the result; the text stays the text", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(30, 1)]), saved = [];
  const lines = [item("function_call", { name: "view_image", arguments: JSON.stringify({ path: "/w/shot.png" }), call_id: "v1" }),
    item("function_call_output", { call_id: "v1", output: [{ type: "input_text", text: "here it is" }, { type: "input_image", image_url: "data:image/png;base64," + png.toString("base64") }] })];
  const x = createNormalizer({ image: (buf, type) => { saved.push(type); return "t2-1-abcdef.png"; } }); for (const l of lines) x.push(l);
  const b = x.items()[0].blocks[0];
  assert.equal(b.status, "done"); assert.equal(b.result.text, "here it is"); assert.deepEqual(b.result.images, [{ name: "t2-1-abcdef.png", mediaType: "image/png" }]); assert.deepEqual(saved, ["image/png"]);
  assert.ok(!JSON.stringify(x.items()).includes("base64"), "no picture bytes in the items");
  const plain = createNormalizer(); for (const l of lines) plain.push(l);
  assert.equal(plain.items()[0].blocks[0].result.images, undefined, "no image option: no pictures"); assert.equal(plain.items()[0].blocks[0].result.imagesLeft, 1);
});

test("codex transcript: a Synced copy (sync-redact.js) drops the encrypted reasoning and reads the same", () => {
  const { cleanLine } = require("../server/sync-redact");
  const synced = SESSION.trim().split("\n").map((l) => cleanLine(l).line).join("\n") + "\n";
  assert.ok(!/encrypted_content/.test(synced), "encrypted_content is not sent");
  const a = createNormalizer(), b = createNormalizer(); a.push(SESSION); b.push(synced);
  assert.deepEqual(b.items().map(proj), a.items().map(proj));
  assert.equal(b.items()[1].blocks[0].text, "Need a directory listing.");
});

test("codex transcript: activity card facts: times, every patched file with exact +/-, an MCP server only when the file names it", () => {
  const long = "+" + "y".repeat(5000);
  const patch = "*** Begin Patch\n*** Update File: src/a.js\n@@\n-old\n+new\n" + long + "\n*** Add File: b.js\n+one\n*** End Patch";
  const x = createNormalizer();
  x.push(item("custom_tool_call", { name: "apply_patch", input: patch, call_id: "p1" }) + item("custom_tool_call_output", { call_id: "p1", output: "Done" }) +
    item("function_call", { name: "mcp__git_hub__list", arguments: "{}", call_id: "m1" }) + item("function_call", { name: "lookup", arguments: "{}", call_id: "m2" }) +
    item("function_call", { name: "search", arguments: "{}", call_id: "m3" }) + ev("mcp_tool_call_end", { call_id: "m3", invocation: { server: "docs", tool: "search" } }));
  const b = Object.fromEntries(x.items().flatMap((i) => i.blocks || []).map((v) => [v.id, v]));
  assert.deepEqual(b.p1.files, ["src/a.js", "b.js"]); assert.deepEqual(b.p1.lines, { add: 3, del: 1 }); assert.ok(b.p1.endedAt > b.p1.startedAt);
  assert.deepEqual(b.m1.mcp, { server: "git_hub", tool: "list" }); assert.ok(!("mcp" in b.m2) && !("endedAt" in b.m2)); assert.deepEqual(b.m3.mcp, { server: "docs", tool: "search" });
});

test("codex transcript: a completed web search is done (no output line follows it), and a patch with Windows line ends names clean paths", () => {
  const x = createNormalizer();
  x.push(item("web_search_call", { status: "completed", action: { type: "search", query: "node 24" } }) +
    item("custom_tool_call", { name: "apply_patch", input: "*** Begin Patch\r\n*** Update File: src\\a.js\r\n@@\r\n-old\r\n+new\r\n*** End Patch\r\n", call_id: "p" }));
  const [web, patch] = x.items().map((i) => i.blocks[0]);
  assert.equal(web.status, "done"); assert.ok(!("endedAt" in web), "the file gives no end time");
  assert.deepEqual(patch.files, ["src\\a.js"]); assert.deepEqual(patch.lines, { add: 1, del: 1 });
});
