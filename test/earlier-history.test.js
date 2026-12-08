// Earlier chats: earlier-history.js on fixture .jsonl files in a temp folder (never the real ~/.byx), and the two read-only HTTP routes on the real server.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createEarlierHistory, normalise, records, MAX_MESSAGES, MAX_READ_BYTES } = require("../server/earlier-history");
const { earlierHandoffText } = require("../v2/earlier-handoff");
const { startServer, ID } = require("./helpers/server");

const ID1 = "2026-11-13T00-21-51-349Z_01a1d248-3a73-752e-ba69-6c1e9a145788", ID2 = "2026-11-12T20-26-20-812Z_01a1d170-9d0b-7037-b56a-5108c62624e3", ID3 = "2026-11-14T09-00-00-000Z_01a1d999-0000-7000-8000-000000000001";
const line = (o) => JSON.stringify(o) + "\n";
const msg = (role, content, extra = {}) => line({ type: "message", id: Math.random().toString(16).slice(2, 10), timestamp: "2026-11-13T00:21:53.586Z", message: { role, content, ...extra } });

// A chat shaped like the ones the old agent wrote: header, model, name, a system prompt, then turns with thinking, a tool call and its result.
function chatFile({ cwd = "C:\\Users\\you\\projects\\demo", name = "Fix the login page", turns = 2, big = 0 } = {}) {
  let s = line({ type: "session", version: 3, id: "x", timestamp: "2026-11-13T00:21:51.349Z", cwd }) + line({ type: "model_change", provider: "p", modelId: "sonnet" }) + line({ type: "session_info", name });
  s += msg("system", "SYSTEM PROMPT THAT MUST NOT SHOW");
  for (let i = 1; i <= turns; i++) {
    s += msg("user", [{ type: "text", text: "question " + i }]);
    s += msg("assistant", [{ type: "thinking", thinking: "SECRET THOUGHT", thinkingSignature: "zzz" }, { type: "text", text: "answer " + i }, { type: "toolCall", id: "call" + i, name: "bash", arguments: { command: "echo " + i } }], { model: "sonnet" });
    s += msg("toolResult", [{ type: "text", text: "out " + i }], { toolCallId: "call" + i, toolName: "bash", isError: false });
  }
  if (big) s += msg("user", [{ type: "text", text: "x".repeat(big) }]);
  return s;
}

function rig(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pihist-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "sessions");
  for (const [rel, body] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
  fs.mkdirSync(dir, { recursive: true });
  return { root, dir, hist: createEarlierHistory({ dir, accountsFile: path.join(root, "session-accounts.json"), now: (() => { let n = 0; return () => (n += 10000); })() }) };    // each call sees a fresh folder listing
}

test("list: the chats in the sessions folder, newest first, with a title, folder and model; only .jsonl files one folder down are read", async (t) => {
  const r = rig(t, { ["--C--demo--/" + ID1 + ".jsonl"]: chatFile(), ["--C--demo--/" + ID2 + ".jsonl"]: chatFile({ name: "", cwd: "C:\\Users\\you\\projects\\other" }), "top.jsonl": chatFile(), ["--C--demo--/notes.txt"]: "x", ["--C--demo--/bad name.jsonl"]: chatFile() });
  fs.utimesSync(path.join(r.dir, "--C--demo--", ID2 + ".jsonl"), new Date("2026-11-14"), new Date("2026-11-14"));
  fs.utimesSync(path.join(r.dir, "--C--demo--", ID1 + ".jsonl"), new Date("2026-11-10"), new Date("2026-11-10"));
  const rows = await r.hist.list();
  assert.deepEqual(rows.map((x) => x.id), [ID2, ID1], "newest file first; the loose file, the text file and an id with a space are left out");
  assert.equal(rows[1].name, "Fix the login page"); assert.equal(rows[1].cwd, "C:\\Users\\you\\projects\\demo"); assert.equal(rows[1].model, "sonnet");
  assert.equal(rows[0].name, "question 1", "no saved name: the first thing asked");
  assert.ok(rows[0].at > rows[1].at && rows[1].startedAt > 0 && rows[1].size > 100);
  assert.deepEqual(rows[0], (await r.hist.list())[0], "a second listing gives the same row (read once while the file is unchanged)");
});

test("list: a missing sessions folder is an empty list, not an error", async (t) => {
  const r = rig(t); fs.rmSync(r.dir, { recursive: true });
  assert.deepEqual(await r.hist.list(), []);
});

test("read: user and assistant text, tool calls with their output; thinking and the system prompt are dropped; the chat's own facts come back", async (t) => {
  const r = rig(t, { ["a/" + ID1 + ".jsonl"]: chatFile({ turns: 2 }) });
  const out = await r.hist.read(ID1); assert.equal(out.ok, true);
  const c = out.chat; assert.deepEqual([c.id, c.name, c.cwd, c.model, c.truncated], [ID1, "Fix the login page", "C:\\Users\\you\\projects\\demo", "sonnet", false]);
  assert.deepEqual(c.messages.map((m) => m.role), ["user", "assistant", "toolResult", "user", "assistant", "toolResult"]);
  assert.deepEqual(c.messages[1].content.map((b) => b.type), ["text", "toolCall"], "no thinking block");
  assert.equal(c.messages[1].content[1].name, "bash"); assert.deepEqual(c.messages[1].content[1].arguments, { command: "echo 1" }, "a small call keeps its arguments as an object");
  const big = normalise({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c9", name: "write", arguments: { path: "/x/y.txt", content: "z".repeat(5000) } }] } }).content[0].arguments;
  assert.equal(typeof big, "string"); assert.match(big, /^\{"path":"\/x\/y\.txt","content":"z+/); assert.match(big, /\n\[cut: \d+ more characters\]$/, "a big call is clipped JSON text with the clip marker");
  assert.equal(c.messages[2].toolCallId, "call1"); assert.equal(c.messages[2].content[0].text, "out 1");
  const all = JSON.stringify(out); assert.doesNotMatch(all, /SECRET THOUGHT|SYSTEM PROMPT|thinkingSignature/);
});

test("read: malformed lines, a half-written last line, odd shapes and empty messages are skipped; the rest still loads", async (t) => {
  const body = chatFile({ turns: 1 }) + "this is not json\n{\"type\":\"message\",\"message\":\n" + "[1,2,3]\n" + line({ type: "message", message: null }) + line({ type: "message", message: { role: "assistant", content: [] } }) + line({ type: "message", message: { role: "user", content: 7 } }) + msg("user", "plain string content") + "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"te";
  const r = rig(t, { ["a/" + ID1 + ".jsonl"]: body });
  const m = (await r.hist.read(ID1)).chat.messages;
  assert.deepEqual(m.map((x) => x.role), ["user", "assistant", "toolResult", "user"]); assert.equal(m[3].content[0].text, "plain string content");
  assert.deepEqual(records("garbage\n{\"a\":1}\n[1]\n  \n{bad"), [{ a: 1 }]);
  assert.equal(normalise({ type: "message", message: { role: "user", content: [{ type: "image", data: "AAAA" }] } }).content[0].text, "[image]", "an image is a marker, its bytes never leave the file");
});

test("read is bounded: only the last messages, long texts cut, and a huge file is read from its end only", async (t) => {
  const r = rig(t, { ["a/" + ID1 + ".jsonl"]: chatFile({ turns: 300, big: 50000 }) });
  const c = (await r.hist.read(ID1)).chat;
  assert.equal(c.messages.length, MAX_MESSAGES); assert.equal(c.truncated, true, "older messages were left out");
  const last = c.messages.at(-1); assert.equal(last.role, "user"); assert.ok(last.content[0].text.length < 20100 && /\[cut: 30000 more characters\]/.test(last.content[0].text));
  assert.equal(c.messages[0].role === "user" || c.messages[0].role === "assistant" || c.messages[0].role === "toolResult", true);
  assert.equal((await r.hist.read(ID1, { messages: 5 })).chat.messages.length, 5, "a caller can ask for fewer");
  // a file bigger than the read cap: the tail is read, the cut first line is dropped, nothing throws
  const huge = path.join(r.dir, "b", ID3 + ".jsonl"); fs.mkdirSync(path.dirname(huge), { recursive: true });
  const fd = fs.openSync(huge, "w"); const head = chatFile({ turns: 1, name: "Huge one" }); fs.writeSync(fd, head);
  const filler = msg("user", [{ type: "text", text: "f".repeat(100000) }]); for (let n = 0; n < Math.ceil(MAX_READ_BYTES / filler.length) + 2; n++) fs.writeSync(fd, filler);
  fs.writeSync(fd, msg("assistant", [{ type: "text", text: "THE LAST WORD" }])); fs.closeSync(fd);
  const h = await r.hist.read(ID3); assert.equal(h.ok, true); assert.equal(h.chat.truncated, true); assert.equal(h.chat.name, "Huge one", "the name comes from the start of the file");
  assert.equal(h.chat.messages.at(-1).content[0].text, "THE LAST WORD");
  assert.ok(JSON.stringify(h).length < 12 * 1024 * 1024, "the answer stays small whatever the file holds");
});

test("path safety: an id is only a lookup key. Traversal, separators, absolute paths, odd characters and links are all refused or not found, and nothing outside the folder is ever read", async (t) => {
  const r = rig(t, { ["a/" + ID1 + ".jsonl"]: chatFile() });
  fs.writeFileSync(path.join(r.root, "outside.jsonl"), chatFile({ name: "OUTSIDE SECRET" }));
  fs.writeFileSync(path.join(r.root, "secret.txt"), "TOP SECRET");
  for (const id of ["../outside", "..\\outside", "a/" + ID1, "a\\" + ID1, path.join(r.root, "outside"), path.join(r.root, "outside.jsonl"), "..", ".", "", "x".repeat(400), ID1 + "\0", ID1 + "/", "%2e%2e%2foutside", "..%2foutside", "C:\\Windows\\win.ini", "con", ID1 + ".jsonl.bak", "a b"]) {
    const o = await r.hist.read(id); assert.equal(o.ok, false, JSON.stringify(id)); assert.ok(["bad_id", "no_such_chat"].includes(o.code), JSON.stringify(id) + " -> " + o.code);
  }
  assert.equal((await r.hist.read(null)).ok, false); assert.equal((await r.hist.read(undefined)).ok, false); assert.equal((await r.hist.read({})).ok, false);
  // a link inside the folder that points outside is not listed and cannot be read
  let linked = false; try { fs.symlinkSync(path.join(r.root, "outside.jsonl"), path.join(r.dir, "a", "2026-11-15T00-00-00-000Z_link.jsonl")); linked = true; } catch { /* no permission to make links here: the other cases above still hold */ }
  if (linked) { assert.equal((await r.hist.read("2026-11-15T00-00-00-000Z_link")).ok, false); assert.ok(!(await r.hist.list()).some((x) => /OUTSIDE/.test(x.name))); }
  assert.ok(!JSON.stringify(await r.hist.list()).includes("OUTSIDE SECRET"));
  assert.equal((await r.hist.read(ID1)).ok, true, "the real one still reads");
});

test("the chat's last account comes from the saved map (keyed by the old agent's own path, any slashes or case) and only when it is a plain account name", async (t) => {
  const r = rig(t, { ["a/" + ID1 + ".jsonl"]: chatFile() });
  const file = path.join(r.dir, "a", ID1 + ".jsonl");
  const folds = require("../src/platform/index.ts").foldsCase;      // letter case is ignored only where the file system ignores it (Windows, macOS)
  fs.writeFileSync(path.join(r.root, "session-accounts.json"), JSON.stringify({ [file.replace(/\\/g, "/").toUpperCase()]: "work" }));
  assert.equal((await r.hist.read(ID1)).chat.account, folds ? "work" : "");
  fs.writeFileSync(path.join(r.root, "session-accounts.json"), JSON.stringify({ [file.replace(/\\/g, "/")]: "work" }));
  assert.equal((await r.hist.read(ID1)).chat.account, "work");
  fs.writeFileSync(path.join(r.root, "session-accounts.json"), JSON.stringify({ [file]: "../evil" })); assert.equal((await r.hist.read(ID1)).chat.account, "");
  fs.writeFileSync(path.join(r.root, "session-accounts.json"), "not json"); assert.equal((await r.hist.read(ID1)).chat.account, "");
});

test("earlierHandoffText: the last turns oldest first, no tool output, cut texts, a home-folder fallback line", () => {
  const chat = { name: "Fix it", cwd: "C:\\Users\\you\\projects\\demo", messages: [{ role: "user", content: [{ type: "text", text: "old question" }] }, { role: "toolResult", content: [{ type: "text", text: "TOOL" }] }, ...Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: "turn " + i + " " + "w".repeat(2000) }] }))] };
  const note = earlierHandoffText(chat, { n: 3 });
  assert.match(note, /^\[Byx earlier chat\] You are continuing an earlier chat \(Fix it\)/); assert.match(note, /It ran in C:\\Users\\you\\projects\\demo\./);
  const turns = note.split("\n").filter((l) => /^(You asked|Claude replied):/.test(l)); assert.equal(turns.length, 3); assert.match(turns[0], /turn 7 /); assert.match(turns[2], /turn 9 /);
  assert.ok(turns.every((l) => l.length < 760), "each turn is cut"); assert.doesNotMatch(note, /TOOL|old question/);
  assert.match(note, /Carry on from there/); assert.match(earlierHandoffText(chat, { fellBack: true }), /home folder instead/);
  assert.match(earlierHandoffText({ messages: [] }), /^\[Byx earlier chat\]/, "an empty chat still makes a valid note");
});

// Counts the fs.promises calls earlier-history.js makes (it calls them as fsp.open / fsp.stat / fsp.readdir, so replacing the properties is seen).
function spyFs(t) {
  const calls = { open: 0, stat: 0, readdir: 0 }, orig = {};
  for (const k of Object.keys(calls)) { orig[k] = fs.promises[k]; fs.promises[k] = function (...a) { calls[k]++; return orig[k].apply(this, a); }; }
  t.after(() => { for (const k of Object.keys(calls)) fs.promises[k] = orig[k]; });
  return { calls, reset: () => { for (const k of Object.keys(calls)) calls[k] = 0; } };
}

test("list at scale: every file is stat-ed but only the newest 300 are opened, an unchanged file is never opened twice, and the event loop keeps turning", async (t) => {
  const files = {}; for (let i = 0; i < 1200; i++) files["d" + (i % 7) + "/2026-01-01T00-00-" + String(i).padStart(4, "0") + "Z_f" + i + ".jsonl"] = chatFile({ name: "chat " + i, turns: 1 });
  const r = rig(t, files);
  // oldest = highest number, so the newest 300 are 0..299
  for (let i = 0; i < 1200; i++) { const when = new Date(Date.UTC(2026, 5, 1) - i * 60000); fs.utimesSync(path.join(r.dir, "d" + (i % 7), "2026-01-01T00-00-" + String(i).padStart(4, "0") + "Z_f" + i + ".jsonl"), when, when); }
  const spy = spyFs(t);
  let turns = 0; const tick = () => { turns++; im = setImmediate(tick); }; let im = setImmediate(tick);
  const rows = await r.hist.list(); clearImmediate(im);
  assert.equal(rows.length, 300); assert.equal(rows[0].name, "chat 0"); assert.equal(rows[299].name, "chat 299");
  assert.equal(spy.calls.open, 300, "only the rows that are returned were opened (small files: one read each)");
  assert.ok(spy.calls.stat >= 1200, "every file was stat-ed to sort by time");
  assert.ok(turns > 10, "the scan gave the event loop a turn many times (" + turns + ")");
  spy.reset(); const again = await r.hist.list();      // the fake clock has moved on, so this rescans (stat only)
  assert.equal(spy.calls.open, 0, "unchanged files are served from the row cache"); assert.deepEqual(again.map((x) => x.id), rows.map((x) => x.id));
  // a newer file appears: it takes the top slot and is the only one read
  const nf = path.join(r.dir, "d0", "2026-02-01T00-00-0000Z_newest.jsonl"); fs.writeFileSync(nf, chatFile({ name: "newest one", turns: 1 }));
  spy.reset(); const third = await r.hist.list(); assert.equal(third[0].name, "newest one"); assert.equal(third.length, 300); assert.equal(spy.calls.open, 1);
});

test("two lists at once share one scan", async (t) => {
  const r = rig(t, { ["a/" + ID1 + ".jsonl"]: chatFile(), ["a/" + ID2 + ".jsonl"]: chatFile() });
  const spy = spyFs(t); const [x, y] = await Promise.all([r.hist.list(), r.hist.list()]);
  assert.equal(x.length, 2); assert.equal(y.length, 2); assert.equal(spy.calls.stat, 2, "each file stat-ed once, not once per caller");
});

test("read: for a file over the read cap, the start of the file is read first, so a model or name set later (in the tail) wins, as in the list", async (t) => {
  const r = rig(t, { ["b/" + ID3 + ".jsonl"]: chatFile({ turns: 1, name: "Early name" }) });
  const huge = path.join(r.dir, "b", ID3 + ".jsonl"), filler = msg("user", [{ type: "text", text: "f".repeat(100000) }]);
  const fd = fs.openSync(huge, "a"); for (let n = 0; n < Math.ceil(MAX_READ_BYTES / filler.length) + 2; n++) fs.writeSync(fd, filler);
  fs.writeSync(fd, line({ type: "model_change", provider: "p", modelId: "opus-late" }) + line({ type: "session_info", name: "Late name" }) + msg("assistant", [{ type: "text", text: "end" }])); fs.closeSync(fd);
  const h = await r.hist.read(ID3); assert.equal(h.ok, true); assert.equal(h.chat.truncated, true);
  assert.equal(h.chat.model, "opus-late", "the later model_change wins over the one in the head"); assert.equal(h.chat.cwd, "C:\\Users\\you\\projects\\demo", "the cwd still comes from the head");
  const row = (await r.hist.list())[0]; assert.equal(row.model, "opus-late"); assert.equal(row.name, "Late name"); assert.equal(h.chat.name, row.name, "the list and the open chat agree");
});

test("read looks the id up in the index: a known chat costs one stat, a new file is found without rescanning the others, a made-up id stats nothing", async (t) => {
  const files = {}; for (let i = 0; i < 60; i++) files["a/2026-01-01T00-00-" + String(i).padStart(4, "0") + "Z_k" + i + ".jsonl"] = chatFile({ turns: 1 });
  const r = rig(t, files); await r.hist.list();
  const spy = spyFs(t), known = "2026-01-01T00-00-0005Z_k5";
  assert.equal((await r.hist.read(known)).ok, true); assert.equal(spy.calls.stat, 1, "one stat to refresh the size"); assert.equal(spy.calls.readdir, 0, "no directory listing at all");
  spy.reset(); fs.writeFileSync(path.join(r.dir, "a", "2026-03-01T00-00-0000Z_fresh.jsonl"), chatFile({ name: "Just appeared", turns: 1 }));
  const fresh = await r.hist.read("2026-03-01T00-00-0000Z_fresh"); assert.equal(fresh.ok, true); assert.equal(fresh.chat.name, "Just appeared");
  assert.ok(spy.calls.stat <= 2, "the other 60 files were not stat-ed again (" + spy.calls.stat + ")");
  spy.reset(); const none = await r.hist.read("2026-03-01T00-00-0000Z_madeup"); assert.equal(none.code, "no_such_chat"); assert.equal(spy.calls.stat, 0);
  // a chat deleted since the scan is a clean not-found, and is dropped from the index
  fs.rmSync(path.join(r.dir, "a", known + ".jsonl")); assert.equal((await r.hist.read(known)).code, "no_such_chat");
});

// ---- the real server: GET /api/v2/earlier-chats (list) and /api/v2/earlier-chats/<id> (one chat). BYX_SESSIONS_DIR points at fixtures, the home is a temp one.
test("HTTP: the list and one chat are served read-only behind the same gates; bad ids are 400, unknown ones 404, writes are 405", async (t) => {
  let dir = "";
  const s = await startServer(t, { prefix: "byx-earlierchats-", setup(home) { dir = path.join(home, "byx-sessions"); fs.mkdirSync(path.join(dir, "a"), { recursive: true }); fs.writeFileSync(path.join(dir, "a", ID1 + ".jsonl"), chatFile({ turns: 1 })); fs.writeFileSync(path.join(home, "outside.jsonl"), chatFile({ name: "OUTSIDE" })); }, env: (home) => ({ BYX_SESSIONS_DIR: path.join(home, "byx-sessions") }) });
  const list = await s.req("GET", "/api/v2/earlier-chats"); assert.equal(list.status, 200); assert.equal(list.json.ok, true);
  assert.deepEqual(list.json.chats.map((c) => [c.id, c.name, c.cwd]), [[ID1, "Fix the login page", "C:\\Users\\you\\projects\\demo"]]);
  assert.ok(!list.body.includes(s.home.slice(0, 14)), "no path of this machine leaves the server");
  const one = await s.req("GET", "/api/v2/earlier-chats/" + encodeURIComponent(ID1)); assert.equal(one.status, 200); assert.equal(one.json.chat.messages.length, 3); assert.doesNotMatch(one.body, /SECRET THOUGHT|SYSTEM PROMPT/);
  assert.equal((await s.req("GET", "/api/v2/earlier-chats/nope")).status, 404);
  const slash = await s.req("GET", "/api/v2/earlier-chats/" + encodeURIComponent("../outside")); assert.equal(slash.status, 400, "a slash in the id is refused before any file is looked at"); assert.ok(!slash.body.includes("OUTSIDE"));
  const slash2 = await s.req("GET", "/api/v2/earlier-chats/..%2foutside"); assert.equal(slash2.status, 400); assert.ok(!slash2.body.includes("OUTSIDE"));
  assert.equal((await s.req("GET", "/api/v2/earlier-chats/%E0%A4%A")).status, 400, "a broken escape is a bad id");
  assert.equal((await s.req("GET", "/api/v2/earlier-chats/..")).status, 404);
  for (const p of ["/api/v2/earlier-chats", "/api/v2/earlier-chats/" + ID1]) for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await s.req(method, p, { "x-byx": "1" })).status, 405, method + " " + p);
  const { request } = require("./helpers/server");
  assert.equal((await request(s.port, "GET", "/api/v2/earlier-chats", {})).status, 403, "no identity, no list");
});
