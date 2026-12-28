// v2/transcript.js: Claude Code transcript lines -> the stable item stream. Driven by one real capture (test/fixtures/v2-term/);
// compaction, sidechains, errors and other shapes the capture did not contain are synthetic and labelled as such.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const T = require("../v2/transcript");

const FX = path.join(__dirname, "fixtures", "v2-term");
const real = fs.readFileSync(path.join(FX, "transcript-sample.jsonl"));
const L = (o) => JSON.stringify(o) + "\n";
const base = { isSidechain: false, userType: "external", sessionId: "s1" };
const u = (uuid, content, extra = {}) => L({ ...base, type: "user", uuid, timestamp: "2026-11-15T03:00:00.000Z", message: { role: "user", content }, ...extra });
const a = (mid, uuid, content, extra = {}) => L({ ...base, type: "assistant", uuid, timestamp: "2026-11-15T03:00:01.000Z", message: { id: mid, role: "assistant", model: "m", content, usage: { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 } }, ...extra });

test("the sample capture becomes: prompt, reply, turn end, prompt, a Write tool call with its result merged in, reply, turn end", () => {
  const n = T.createNormalizer(); n.push(real);
  const items = n.items();
  assert.deepEqual(items.map((i) => i.type + ":" + (i.role || "")), ["message:user", "message:assistant", "turn_end:", "message:user", "message:assistant", "message:assistant", "turn_end:"]);
  assert.equal(items[0].blocks[0].text, "Reply with exactly: hi");
  assert.equal(items[1].id, "msg_sample01"); assert.equal(items[1].model, "claude-sonnet-5-5");
  assert.deepEqual(items[1].usage, { input: 2, output: 4, cacheWrite: 23434, cacheRead: 34695 });
  assert.equal(items[2].durationMs, 2811);
  const tool = items[4].blocks[0];
  assert.equal(tool.type, "tool_use"); assert.equal(tool.name, "Write"); assert.equal(tool.label, "probe.txt");
  assert.equal(tool.status, "done"); assert.equal(tool.result.isError, false); assert.equal(tool.result.decision, "once", "the person approved it once");
  assert.match(tool.result.text, /File created successfully/); assert.equal(tool.input.content, "hi");
  assert.equal(n.title, "Greeting reply", "ai-title is the title"); assert.equal(n.errors, 0);
  assert.ok(!JSON.stringify(items).includes("Example session hook"), "hook attachments never reach the browser");
  assert.ok(!items.some((i) => i.type === "message" && i.blocks.some((b) => b.type === "tool_result")), "no separate tool-result messages");
});

test("feeding the file in arbitrary pieces (even inside a multi-byte character) gives the same items, and only changed items come back", () => {
  const whole = T.createNormalizer(); whole.push(real);
  const bytes = Buffer.concat([real, Buffer.from(L({ ...base, type: "user", uuid: "uni", timestamp: "2026-11-15T03:00:00.000Z", message: { role: "user", content: "caf\u00e9 \u2615 \ud83d\ude00" } }))]);
  whole.reset(); whole.push(bytes);
  for (const step of [1, 7, 333, 5000]) {
    const n = T.createNormalizer(); const seen = new Map();
    for (let i = 0; i < bytes.length; i += step) for (const it of n.push(bytes.subarray(i, i + step))) seen.set(it.id, it);
    assert.deepEqual(n.items(), whole.items(), "step " + step);
    assert.deepEqual([...seen.values()].map((x) => x.id).sort(), whole.items().map((x) => x.id).sort());
  }
  assert.equal(whole.items().at(-1).blocks[0].text, "caf\u00e9 \u2615 \ud83d\ude00");
  const n = T.createNormalizer(); n.push(real);
  assert.deepEqual(n.push(""), [], "nothing new, nothing returned");
  const more = n.push(u("x1", "next")); assert.equal(more.length, 1); assert.equal(more[0].blocks[0].text, "next");
});

test("the tags Claude Code puts around pasted text are not shown; the text is, and the same words typed by a person stay", () => {
  const n = T.createNormalizer(), wrap = (id, s) => '<pasted_content id="' + id + '">\n' + s + '\n</pasted_content id="' + id + '">\n';
  const shown = (s) => { n.reset(); const it = n.push(u("p1", s)); return it.length ? it[0].blocks.map((b) => b.text || b.type) : []; };
  assert.deepEqual(shown("\n\n" + wrap("a1b2", "line one\n  line two")), ["line one\n  line two\n"]);
  assert.deepEqual(shown("look at this\n\n" + wrap("a1b2", "one\ntwo") + "\nand " + "\n\n" + wrap("c3d4", "three")), ["look at this\n\none\ntwo\n\nand \n\nthree\n"]);
  const typed = 'why does the bubble show </pasted_content id="a1b2"> and <pasted_content id="a1b2"> here?'; assert.deepEqual(shown(typed), [typed]);
  for (const alone of ['</pasted_content id="a1b2">\nwhat is this', '<pasted_content id="a1b2">\nx\n</pasted_content id="ffff">']) assert.deepEqual(shown(alone), [alone], "not a pair: not a wrapper");
  assert.deepEqual(shown(wrap("a1b2", 'a log:\n<pasted_content id="c3d4">\nx\n</pasted_content id="c3d4">')), ['a log:\n<pasted_content id="c3d4">\nx\n</pasted_content id="c3d4">\n'], "tags inside the pasted text are its own");
  n.reset(); const pic = n.push(u("p2", "\n\n" + wrap("a1b2", "[image: /x/term-images/t1-5-abcdef.png]\nwhat is\nthis")))[0].blocks; assert.deepEqual(pic.map((b) => b.type), ["image", "text"]);
});
test("a line that is not finished waits; flush() takes a final complete line without a newline", () => {
  const n = T.createNormalizer(); const line = u("p1", "hello").trimEnd();
  assert.deepEqual(n.push(line.slice(0, 40)), []); assert.deepEqual(n.push(line.slice(40)), []);
  assert.equal(n.flush().length, 1); assert.equal(n.items()[0].blocks[0].text, "hello");
  n.reset(); n.push('{"type":"user","uuid":"half","message":{"content":"x'); assert.deepEqual(n.flush(), [], "a half line is kept, not guessed"); assert.equal(n.items().length, 0);
});

test("one message id across several lines (one block per line) is ONE item that grows; a tool result is merged by tool_use_id", () => {
  const n = T.createNormalizer();
  n.push(a("msg_1", "a1", [{ type: "thinking", thinking: "hmm" }]));
  n.push(a("msg_1", "a2", [{ type: "text", text: "Looking." }]));
  n.push(a("msg_1", "a3", [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "npm test\nsecond line" } }]));
  assert.equal(n.items().length, 1); assert.deepEqual(n.items()[0].blocks.map((b) => b.type), ["thinking", "text", "tool_use"]);
  assert.equal(n.items()[0].blocks[2].label, "npm test"); assert.equal(n.items()[0].blocks[2].status, "running");
  const up = n.push(u("r1", [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "boom" }], is_error: true }], { permissionDecision: { decision: "reject", source: "user_reject" } }));
  assert.equal(up.length, 1); assert.equal(up[0].id, "msg_1");
  const blk = n.items()[0].blocks[2]; assert.equal(blk.status, "error"); assert.deepEqual(blk.result, { text: "boom", isError: true, decision: "denied" });
  assert.equal(n.items().length, 1, "still one item: the result did not become a message");
  const dup = n.push(a("msg_1", "a3", [{ type: "tool_use", id: "toolu_1", name: "Bash", input: {} }])); assert.deepEqual(dup, [], "a replayed line (same uuid) is ignored");
});

test("an unmatched tool result stays visible as a user message; a session-wide approval is labelled", () => {
  const n = T.createNormalizer();
  n.push(u("r2", [{ type: "tool_result", tool_use_id: "toolu_gone", content: "late" }]));
  assert.deepEqual(n.items()[0].blocks[0], { type: "tool_result", toolUseId: "toolu_gone", text: "late", isError: false });
  assert.equal(T.decisionOf({ decision: "accept", grantScope: "session" }), "session"); assert.equal(T.decisionOf({ decision: "accept", grantScope: "once" }), "once");
  assert.equal(T.decisionOf(undefined), null); assert.equal(T.decisionOf({ decision: "weird" }), null);
});

test("what the person never typed is not sent: meta lines, system reminders, bookkeeping, attachments", () => {
  const n = T.createNormalizer();
  n.push(u("m1", "meta text", { isMeta: true }));
  n.push(u("m2", "<system-reminder>be careful</system-reminder>"));
  n.push(u("m3", [{ type: "text", text: "<local-command-caveat>x</local-command-caveat>" }]));
  n.push(L({ type: "attachment", uuid: "at1", attachment: { type: "hook_success", content: "secret hook text" } }));
  for (const t of ["last-prompt", "mode", "permission-mode", "session-owner", "atis-latch", "file-history-snapshot", "file-history-delta", "api-request", "api-request-blob", "api-request-shape", "tools-used"]) n.push(L({ type: t, uuid: "bk-" + t }));
  n.push(L({ ...base, type: "system", subtype: "stop_hook_summary", uuid: "s9" })); n.push(L({ ...base, type: "system", subtype: "informational", uuid: "s10", content: "x" }));
  assert.deepEqual(n.items(), []);
  n.push(u("m4", [{ type: "text", text: "see this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA".repeat(1000) } }]));
  const blocks = n.items()[0].blocks; assert.deepEqual(blocks, [{ type: "text", text: "see this" }, { type: "image", mediaType: "image/png" }]);
  assert.ok(!JSON.stringify(n.items()).includes("AAAA"), "pixels are never sent");
});

test("subagent (sidechain) lines are kept and flagged; compaction (synthetic, from documented names) becomes a compact item", () => {
  const n = T.createNormalizer();
  n.push(a("msg_s", "s1", [{ type: "text", text: "inside the subagent" }], { isSidechain: true }));
  assert.equal(n.items()[0].sidechain, true);
  n.push(L({ ...base, type: "system", subtype: "compact_boundary", uuid: "cb", timestamp: "2026-11-15T03:05:00.000Z", content: "Conversation compacted" }));
  n.push(u("cs", "This session is being continued... summary of everything", { isCompactSummary: true }));
  const c = n.items().filter((i) => i.type === "compact"); assert.equal(c.length, 2);
  assert.equal(c[0].text, "Conversation compacted"); assert.match(c[1].text, /summary of everything/);
});

test("long inputs and results are clamped and flagged; tool labels are short", () => {
  const n = T.createNormalizer(); const big = "x".repeat(9000);
  n.push(a("msg_big", "b1", [{ type: "tool_use", id: "toolu_b", name: "Write", input: { file_path: "C:\\a\\b\\c.txt", content: big } }]));
  n.push(u("br", [{ type: "tool_result", tool_use_id: "toolu_b", content: "y".repeat(20000) }]));
  const blk = n.items()[0].blocks[0];
  assert.equal(blk.input.content.length, 4000); assert.equal(blk.truncated, true); assert.equal(blk.result.text.length, 8000); assert.equal(blk.result.truncated, true);
  assert.equal(blk.label, "c.txt");
  assert.equal(T.toolLabel("Bash", { command: "git status\nmore" }), "git status"); assert.equal(T.toolLabel("WebFetch", { url: "https://example.com/a/b" }), "example.com");
  assert.equal(T.toolLabel("Grep", { pattern: "TODO" }), "TODO"); assert.equal(T.toolLabel("Mystery", { a: "first", b: "second" }), "first"); assert.equal(T.toolLabel("Mystery", null), "");
  const huge = T.clampInput({ a: "z".repeat(30000) }); assert.equal(huge.truncated, true); assert.ok(JSON.stringify(huge.input).length < 3000);
});

test("garbage lines are counted, not thrown", () => {
  const n = T.createNormalizer(); n.push("not json\n{\"type\":\n[1,2]\n" + u("g1", "ok"));
  assert.equal(n.items().length, 1); assert.equal(n.errors, 2);
});

test("snapshot keeps the newest items; markers merge by time; context size comes from the newest main-thread usage", () => {
  const n = T.createNormalizer(); n.push(real); const items = n.items();
  const s = T.snapshot(items, 3); assert.equal(s.items.length, 3); assert.equal(s.truncatedBefore, items.length - 3); assert.equal(s.items.at(-1), items.at(-1));
  assert.deepEqual(T.snapshot(items, 300), { items, truncatedBefore: 0 });
  const many = Array.from({ length: 5000 }, (_, i) => ({ i })), big = T.snapshot(many, 4000);      // the page pages back to the first message: more than 2000 must be reachable
  assert.equal(big.items.length, 4000); assert.equal(big.truncatedBefore, 1000); assert.equal(T.snapshot(many, 99999).items.length, 5000, "the cap is 20000, not the request");
  const mid = items[3].at - 1, mk = { type: "swap", id: "swap-1", at: mid, from: "spare", to: "work" };
  const merged = T.mergeMarkers(items, [mk]); assert.equal(merged.indexOf(mk), 3, "placed before the item that came after it");
  assert.equal(T.mergeMarkers(items, [{ ...mk, at: 9e15 }]).at(-1).id, "swap-1"); assert.equal(T.mergeMarkers(items, []), items);
  const cs = T.contextStats(items); assert.equal(cs.tokens, 2 + 264 + 63365); assert.equal(cs.window, 200000); assert.equal(cs.pct, 32); assert.equal(cs.model, "claude-sonnet-5-5");
  assert.equal(T.contextWindowFor("claude-opus-4-8[1m]"), 1000000); assert.deepEqual(T.contextStats([]), { tokens: 0, window: 200000, pct: 0, model: null });
});

// ---- images the person attached in the chat: the bridge saves them under term-images and names the file in the prompt ("[image: <path>]" lines)
test("a prompt that names saved chat images becomes image blocks (by file name, never the path) plus the text; other bracket text stays text", () => {
  const n = T.createNormalizer();
  n.push(u("u1", "[image: C:\\data\\term-images\\t1-1700000000000-a1b2c3.png]\n[image: /srv/byx/term-images/t1-1700000000001-d4e5f6.jpg]\nwhat is this?"));
  n.push(u("u2", "[image: C:\\data\\term-images\\new-1700000000002-0a0b0c.webp]"));
  n.push(u("u3", "[image: C:\\Users\\you\\secret.png]\nnot ours"));
  n.push(u("u4", [{ type: "text", text: "[image: C:\\data\\term-images\\t1-1700000000003-112233.gif]\nin an array" }]));
  const [a1, a2, a3, a4] = n.items();
  assert.deepEqual(a1.blocks, [{ type: "image", name: "t1-1700000000000-a1b2c3.png" }, { type: "image", name: "t1-1700000000001-d4e5f6.jpg" }, { type: "text", text: "what is this?" }]);
  assert.deepEqual(a2.blocks, [{ type: "image", name: "new-1700000000002-0a0b0c.webp" }], "an image alone is still a message");
  assert.deepEqual(a3.blocks, [{ type: "text", text: "[image: C:\\Users\\you\\secret.png]\nnot ours" }], "only files in a term-images folder are ours");
  assert.deepEqual(a4.blocks, [{ type: "image", name: "t1-1700000000003-112233.gif" }, { type: "text", text: "in an array" }]);
});

// A picture a tool returned (Claude Code's Read of a .png, an MCP screenshot): the result carries the file name the reader's image option saved it under, never the bytes.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 3)]), JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 5)]);
const pic = (buf, type) => ({ type: "image", source: { type: "base64", media_type: type, data: buf.toString("base64") } });
const readWithPic = (content, opts) => { const n = T.createNormalizer(opts); n.push(a("mr", "ar", [{ type: "tool_use", id: "tr1", name: "Read", input: { file_path: "/w/shot.png" } }])); n.push(u("ur", [{ type: "tool_result", tool_use_id: "tr1", content }])); return n.items()[0].blocks[0]; };

test("a tool_result picture: saved through the reader's image option and named on the result, its type read from its bytes; the bytes never reach the item", () => {
  const saved = [];
  const image = (buf, type) => { saved.push({ len: buf.length, type }); return "t1-" + saved.length + "-abcdef." + (type === "image/png" ? "png" : "jpg"); };
  const b = readWithPic([pic(PNG, "image/png"), pic(JPG, "image/png"), { type: "text", text: "a picture" }], { image });
  assert.equal(b.status, "done"); assert.equal(b.result.text, "[image]\n[image]\na picture", "the text still says where the pictures were");
  assert.deepEqual(b.result.images, [{ name: "t1-1-abcdef.png", mediaType: "image/png" }, { name: "t1-2-abcdef.jpg", mediaType: "image/jpeg" }], "the JPEG labelled png is saved as what its bytes are");
  assert.deepEqual(saved, [{ len: PNG.length, type: "image/png" }, { len: JPG.length, type: "image/jpeg" }]);
  assert.equal(b.result.imagesLeft, undefined);
  assert.ok(!JSON.stringify(b).includes(PNG.toString("base64")) && !JSON.stringify(b).includes("data:"), "no base64 and no data: URL in what the page gets");
});

test("a tool_result picture: no image option (a synced record, a test) shows none and counts it; not a real picture, too big, a save that fails, or over the cap of 4 is counted, never shown", () => {
  const none = readWithPic([pic(PNG, "image/png")]);
  assert.equal(none.result.images, undefined); assert.equal(none.result.imagesLeft, 1); assert.equal(none.result.text, "[image]");
  let k = 0; const image = () => "t1-" + (++k) + "-abcdef.png";
  const svg = { type: "image", source: { type: "base64", media_type: "image/svg+xml", data: Buffer.from("<svg onload=alert(1)>").toString("base64") } };
  const huge = { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(6e6 + 4) } };
  const odd = readWithPic([svg, huge, { type: "image", source: { type: "url", url: "https://example.com/x.png" } }, { type: "image", source: { type: "byx-image", sha256: "a".repeat(64), media_type: "image/png" } }], { image });
  assert.equal(odd.result.images, undefined); assert.equal(odd.result.imagesLeft, 2, "the SVG and the oversized one; a source with no bytes here is only text"); assert.equal(k, 0, "nothing was handed to the saver");
  assert.equal(readWithPic([pic(PNG, "image/png")], { image: () => null }).result.imagesLeft, 1, "a save that fails is counted");
  assert.equal(readWithPic([pic(PNG, "image/png")], { image: () => { throw new Error("disk full"); } }).result.imagesLeft, 1, "a save that throws is counted");
  const six = readWithPic(Array.from({ length: 6 }, () => pic(PNG, "image/png")), { image });
  assert.equal(six.result.images.length, 4); assert.equal(six.result.imagesLeft, 2);
});

// ---- the activity card's facts on tool_use blocks (made-up lines)
const at = (sec) => "2026-11-15T03:00:" + String(sec).padStart(2, "0") + ".000Z";
let k = 0;
const call = (id, name, input, sec, extra = {}) => L({ ...base, type: "assistant", uuid: "a-" + id, timestamp: at(sec), message: { id: "m-" + id, role: "assistant", content: [{ type: "tool_use", id, name, input }] }, ...extra });
const done = (id, sec, extra = {}, content = "ok") => L({ ...base, type: "user", uuid: "r-" + id, timestamp: at(sec), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...extra });
const poll = (evalIds, parent, sec, body = "") => L({ ...base, type: "attachment", uuid: "p" + ++k, parentUuid: parent, timestamp: at(sec), attachment: { type: "poll_events", envelopes: evalIds.map((e) => '<event nonce="n" kind="repl-eval" eval="' + e + '" status="settled">' + body + "</event>") } });
const started = (id, evalId, sec) => done(id, sec, { toolUseResult: { asyncDispatched: true, evalId } }, "(dispatched)");
const block = (n, id) => n.items().flatMap((i) => i.blocks || []).find((b) => b.type === "tool_use" && b.id === id);
const read = (bytes) => { const n = T.createNormalizer(); n.push(bytes); return n; };

test("facts: times, MCP names, exact +/- on a long input; a missing fact is left out", () => {
  const long = "x\n".repeat(4000);
  const n = read(call("t1", "mcp__my_server__get_issue", {}, 1) + done("t1", 3) + call("t2", "Edit", { file_path: "/w/a.js", old_string: long, new_string: long + "y" }, 4) +
    done("t2", 5, { toolUseResult: { structuredPatch: [{ lines: [" x", "-a", "+b", "+c"] }] } }) + call("t3", "Write", { file_path: "/w/n", content: long }, 6) +
    done("t3", 7, { toolUseResult: { type: "create", content: long, structuredPatch: [] } }) + call("t4", "Edit", { file_path: "/w/b" }, 8) + done("t4", 9));
  assert.deepEqual(block(n, "t1").mcp, { server: "my_server", tool: "get_issue" });
  assert.equal(block(n, "t1").endedAt - block(n, "t1").startedAt, 2000);
  assert.equal(block(n, "t2").truncated, true); assert.deepEqual(block(n, "t2").lines, { add: 2, del: 1 });
  assert.deepEqual(block(n, "t3").lines, { add: 4000, del: 0 });
  assert.ok(!("lines" in block(n, "t4")) && !("mcp" in block(n, "t4")) && !("script" in block(n, "t4")));
});

test("facts: an early result keeps a script running; the delivery ends it and ties the inner calls, which have no times", () => {
  const n = read(call("s1", "REPL", { code: "a" }, 1) + started("s1", 1, 2));
  assert.equal(block(n, "s1").status, "done"); assert.deepEqual(block(n, "s1").script, { state: "running" }); assert.ok(!("endedAt" in block(n, "s1")));
  n.push(poll([1], "r-s1", 9) + call("repl_1", "Read", { file_path: "/w/i" }, 9, { isVirtual: true, parentUuid: "p" + k, uuid: "v1" }) + done("repl_1", 9, { isVirtual: true, parentUuid: "v1" }));
  assert.deepEqual(block(n, "s1").script, { state: "ended" }); assert.ok(block(n, "s1").endedAt);
  const i = block(n, "repl_1");
  assert.equal(i.inner, true); assert.equal(i.scriptId, "s1"); assert.ok(!("startedAt" in i) && !("endedAt" in i));
});

test("facts: parallel scripts delivered together leave inner calls unlinked; eval 1 is not eval 12; a prompt ends an unproven script with no end time", () => {
  const n = read(call("s1", "REPL", {}, 1) + started("s1", 1, 1) + call("s2", "REPL", {}, 2) + started("s2", 12, 2));
  n.push(poll([1], "r-s2", 3, "<error>boom</error>"));
  assert.deepEqual(block(n, "s1").script, { state: "ended", failed: true }); assert.deepEqual(block(n, "s2").script, { state: "running" });
  n.push(u("p-int", "[Request interrupted by user]"));
  assert.deepEqual(block(n, "s2").script, { state: "ended" }); assert.ok(!("endedAt" in block(n, "s2")));
  const two = read(call("s1", "REPL", {}, 1) + started("s1", 1, 1) + call("s2", "REPL", {}, 2) + started("s2", 2, 2) + poll([1, 2], "r-s2", 3) +
    call("repl_x", "Read", {}, 3, { isVirtual: true, parentUuid: "p" + (k), uuid: "vx" }));
  assert.ok(!("scriptId" in block(two, "repl_x")));
});

test("facts: a script with a synchronous result ends at once, and its inner calls are tied to it", () => {
  const n = read(call("s1", "REPL", {}, 1) + call("repl_1", "Bash", { command: "ls" }, 1, { isVirtual: true, parentUuid: "a-s1", uuid: "v1" }) + done("s1", 4));
  assert.deepEqual(block(n, "s1").script, { state: "ended" }); assert.ok(block(n, "s1").endedAt); assert.equal(block(n, "repl_1").scriptId, "s1");
});

test("facts: a chat read line by line as it grows gives the same items as one read whole (live and after a reload)", () => {
  const all = call("s1", "REPL", {}, 1) + started("s1", 1, 2) + poll([1], "r-s1", 5) + call("repl_1", "Edit", { file_path: "/w/i" }, 5, { isVirtual: true, parentUuid: "p" + k, uuid: "v1" }) +
    done("repl_1", 5, { isVirtual: true, parentUuid: "v1", toolUseResult: { structuredPatch: [{ lines: ["+a"] }] } }) + call("b1", "Bash", { command: "npm test" }, 6) + done("b1", 8);
  const live = T.createNormalizer(); for (const l of all.split("\n").filter(Boolean)) live.push(l + "\n");
  assert.deepEqual(live.items(), read(all).items());
  assert.deepEqual(block(live, "repl_1").lines, { add: 1, del: 0 }); assert.equal(block(live, "repl_1").scriptId, "s1");
});

test("clampInput: an input too large to send keeps the file it is about, so every reader's call still names its file (and a job counts that file once)", async () => {
  const big = "x".repeat(30000);
  for (const key of ["file_path", "path", "notebook_path"]) {
    const c = T.clampInput({ [key]: "/w/big.js", content: big, old_string: "short", replace_all: true });
    assert.equal(c.truncated, true); assert.equal(c.input[key], "/w/big.js", key + " is kept");
    assert.equal(typeof c.input.preview, "string"); assert.deepEqual(Object.keys(c.input).sort(), [key, "preview"].sort(), "nothing else: half an edit would draw as a wrong diff");
    assert.ok(JSON.stringify(c.input).length < 3200);
  }
  assert.deepEqual(Object.keys(T.clampInput({ file_path: "p".repeat(5000), content: big }).input), ["preview"], "a path that is itself huge is not a path");
  assert.deepEqual(Object.keys(T.clampInput({ file_path: { a: 1 }, path: 7, content: big }).input), ["preview"], "only text");
  assert.equal(T.clampInput({ description: "Build it", code: big }).input.description, "Build it", "a large script keeps what it says it does");
  assert.equal(T.clampInput({ description: "d".repeat(5000), code: big }).input.description.length, 1000);
  // the same file edited twice, one of them with a huge input: one file in the job's title
  const { jobsOf, jobView } = await import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "jobs.js")).href);
  const step = (id, input) => ({ type: "tool_use", id, name: "Write", input: T.clampInput(input).input, label: "", status: "done", result: { text: "ok", isError: false } });
  assert.equal(jobView(jobsOf([step("a", { file_path: "/w/big.js", content: "small" }), step("b", { file_path: "/w/big.js", content: big })])[0]).title, "Edited 1 file");
});
