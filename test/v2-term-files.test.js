"use strict";
// Files in chats (any type, not only pictures): the upload route (POST /api/v2/term-files: its write guard, the 25 MB limit, names made safe, no way out of the
// chat's folder), the store under <data>/term-files/<chat>/ (bridge/files.ts), and the message the CLI gets: "[file: <path>]" lines after any image lines and
// before the text, which the transcript reads back as file chips.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const F = require("../src/terminals/bridge/files.ts");
const { textBlocks } = require("../src/terminals/transcript/base.ts");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tfiles-"));
class Bad extends Error { constructor(m, code = "bad_request") { super(m); this.code = code; } }
const bad = (m, c) => new Bad(m, c);

test("safeName: only the last part of a path, plain letters, digits, dot, dash and underscore, no leading dot, at most 100 characters with the extension kept", () => {
  const cases = [
    ["report.pdf", "report.pdf"], ["../../etc/passwd", "passwd"], ["..\\..\\Windows\\win.ini", "win.ini"], ["C:\\Users\\you\\My Notes (1).txt", "My_Notes_1_.txt"],
    [".env", "file.env"], ["...", "file"], ["", "file"], [null, "file"], ["résumé final.docx", "resume_final.docx"], ["a\u0000b\nc.txt", "abc.txt"],
    ["con.txt", "con.txt"], ["photo..jpg", "photo.jpg"], ["日本語.txt", "file.txt"], ["x<>:\"|?*.log", "x_.log"],
  ];
  for (const [inp, want] of cases) assert.equal(F.safeName(inp), want, JSON.stringify(inp));
  const long = F.safeName("a".repeat(300) + ".tar.gz"); assert.ok(long.length <= 100 && long.endsWith(".gz"), long);
  for (const [inp] of cases) assert.match(F.safeName(inp), /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "every safe name fits the stored-id shape");
});

test("files store: save under <data>/term-files/<chat>/, refuse empty and oversize, ids name only that folder, resolve per chat, adopt moves New chat's uploads", () => {
  const dir = tmp(); let t = 1700000000000; const files = F.createFiles({ dataDir: dir, now: () => t++, bad });
  const a = files.save("new", "notes.txt", Buffer.from("hello"));
  assert.match(a.id, /^new\/\d+-[0-9a-f]{6}-notes\.txt$/); assert.equal(a.size, 5); assert.equal(a.name, "notes.txt");
  assert.equal(path.dirname(a.path), path.join(dir, "term-files", "new")); assert.equal(fs.readFileSync(a.path, "utf8"), "hello");
  const evil = files.save("t3", "../../../outside.sh", Buffer.from("x")); assert.equal(path.dirname(evil.path), path.join(dir, "term-files", "t3"), "a path in the name never leaves the folder");
  assert.throws(() => files.save("new", "e.txt", Buffer.alloc(0)), /empty/);
  assert.throws(() => files.save("new", "big.bin", Buffer.alloc(F.MAX_FILE_BYTES + 1)), (e) => e.code === "too_large" && /The limit is 25 MB a file/.test(e.message));
  for (const c of ["../x", "t", "T1", "new/..", "t123456789", ""]) assert.throws(() => files.save(c, "a.txt", Buffer.from("x")), /chat must be/, c);
  // ids: only the exact shape, only the chat's own
  for (const id of ["new/../t3/" + path.basename(evil.path), "../new/" + path.basename(a.path), "new/" + path.basename(a.path) + "/..", "new\\" + path.basename(a.path), "/etc/passwd", "new/.hidden", "t3/" + path.basename(a.path)]) assert.equal(files.pathOf(id), null, id);
  assert.equal(files.pathOf(a.id), a.path); assert.equal(files.pathOf(a.id, "t3"), null, "another chat's id is not this chat's");
  assert.deepEqual(files.resolve("new", [a.id, a.id]), [a.path], "the same file twice is named once");
  assert.throws(() => files.resolve("t3", [a.id]), /missing/); assert.throws(() => files.resolve("t3", "x"), /list/);
  assert.throws(() => files.resolve("new", Array(F.MAX_FILES + 1).fill(a.id)), /at most 10/);
  assert.deepEqual(files.resolve("t3", undefined), []);
  const moved = files.adopt("t7", [a.id]);
  assert.deepEqual(moved, [path.join(dir, "term-files", "t7", path.basename(a.path))]); assert.ok(fs.existsSync(moved[0]) && !fs.existsSync(a.path));
  assert.throws(() => files.adopt("t8", [a.id]), /missing/, "an id is used once");
  assert.equal(files.withFiles(["/d/a.txt", "/d/b.pdf"], "read these"), "[file: /d/a.txt]\n[file: /d/b.pdf]\nread these");
  assert.equal(files.withFiles([], "just text"), "just text");
  const b = files.save("new", "b.txt", Buffer.from("b")); assert.equal(files.remove(b.id, "t1"), false); assert.equal(files.remove(b.id), true); assert.ok(!fs.existsSync(b.path));
  assert.equal(files.remove("new/../../x"), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("files store: New chat uploads left for over a day are deleted on a later upload", () => {
  const dir = tmp(); let t = Date.now(); const files = F.createFiles({ dataDir: dir, now: () => t, bad });
  const old = files.save("new", "old.txt", Buffer.from("o")); const past = (Date.now() - 2 * 86400000) / 1000; fs.utimesSync(old.path, past, past);
  t += 2 * 3600 * 1000; files.save("new", "fresh.txt", Buffer.from("f"));
  assert.ok(!fs.existsSync(old.path), "the stale upload is gone");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("transcript: the chat's own [file: ...] lines (after any image lines) come back as file blocks with the name the person gave; any other path stays text", () => {
  const id = (x) => x;
  const sent = "[image: /srv/byx/term-images/t1-1700000000001-d4e5f6.jpg]\n[file: /srv/byx/term-files/t1/1700000000002-a1b2c3-report.pdf]\n[file: C:\\data\\term-files\\t1\\1700000000003-0a0b0c-notes.txt]\nsummarise these";
  assert.deepEqual(textBlocks(sent, id), [{ type: "image", name: "t1-1700000000001-d4e5f6.jpg" }, { type: "file", name: "report.pdf" }, { type: "file", name: "notes.txt" }, { type: "text", text: "summarise these" }]);
  assert.deepEqual(textBlocks("[file: /srv/byx/term-files/t2/1700000000002-a1b2c3-a.log]", id), [{ type: "file", name: "a.log" }], "a file alone");
  assert.deepEqual(textBlocks("[file: /home/demo/secret.txt]\nnot ours", id), [{ type: "text", text: "[file: /home/demo/secret.txt]\nnot ours" }]);
  assert.deepEqual(textBlocks("[file: /x/term-files/../1700000000002-a1b2c3-a.log]", id).map((b) => b.type), ["text"], "not a chat folder");
});

// ---- the bridge: send and create carry file ids
const B = require("../v2/terminal-bridge");
function rig() {
  const dir = tmp(), T = new Map(), calls = { submit: [], create: [] };
  const mk = (id, o = {}) => ({ id, name: "probe", cwd: "/home/you/projects/example-app", status: "idle", needsInput: null, p: { pid: 42 }, pid: 42, buf: "", outTotal: 0, subs: new Set(), eventsFile: null, transcript: null,
    account: "default", model: "", permissionMode: "default", source: "ui", createdAt: 1000, lastActiveAt: null, turns: 2, sid: "s-" + id, exitCode: null, turnStart: 0, sessionStarted: true, ...o });
  T.set("t1", mk("t1"));
  const terms = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map(terms.info),
    info: (t) => ({ id: t.id, name: t.name, cwd: t.cwd, status: t.status, model: t.model, permissionMode: t.permissionMode, account: t.account, pid: t.pid, source: t.source, createdAt: t.createdAt, lastActiveAt: t.lastActiveAt, turns: t.turns, sid: t.sid, exitCode: t.exitCode, live: !!t.p }),
    submit: async (id, text) => { calls.submit.push([id, text]); }, write: () => true, takeInterrupted: () => false, clearNeeds: () => false,
    create: (c) => { calls.create.push(c); const t = mk("t" + (T.size + 1), { cwd: c.cwd, turns: 0 }); T.set(t.id, t); return t; },
    remove: (id) => { T.delete(id); }, kill: () => {}, waitReady: async () => {}, modes: () => ["default", "plan"],
  };
  const bridge = B.createBridge({ terms, dataDir: dir, projScan: () => [{ name: "probe", path: "/home/you/projects/example-app" }], bcast: () => {}, push: { notify: () => {} }, home: "/home/you", accounts: ["default"], defaultAccount: () => "default", dirExists: () => true });
  const msgs = [], reply = (m) => msgs.push(m);
  const ask = async (m, type) => { const n = msgs.length; bridge.handleWs(m, { reply, login: "me", ws: {} }); for (let i = 0; i < 200; i++) { const hit = msgs.slice(n).filter((x) => x.type === type || x.type === "v2_term_error"); if (hit.length) return hit[0]; await new Promise((r) => setTimeout(r, 10)); } assert.fail("no answer to " + JSON.stringify(m)); };
  const files = F.createFiles({ dataDir: dir, bad });
  return { dir, T, calls, bridge, ask, files };
}

test("send with files: the CLI gets one [file: <path>] line per file, after the image lines and before the text; a missing, foreign or bad id sends nothing", async (t) => {
  const r = rig(); t.after(() => { r.bridge.stop && r.bridge.stop(); fs.rmSync(r.dir, { recursive: true, force: true }); });
  const a = r.files.save("t1", "log.txt", Buffer.from("line")), b = r.files.save("t1", "spec sheet.pdf", Buffer.from("%PDF"));
  const ack = await r.ask({ type: "v2_term_send", id: "t1", text: "what failed?", files: [a.id, b.id], rid: 1 }, "v2_term_ack");
  assert.equal(ack.type, "v2_term_ack", JSON.stringify(ack));
  assert.deepEqual(r.calls.submit.at(-1), ["t1", "[file: " + a.path + "]\n[file: " + b.path + "]\nwhat failed?"]);
  assert.ok(b.path.endsWith("spec_sheet.pdf") && path.dirname(a.path) === path.join(r.dir, "term-files", "t1"), "kept in the chat's own folder");
  const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  await r.ask({ type: "v2_term_send", id: "t1", text: "both", images: [{ mimeType: "image/png", data: png }], files: [a.id], rid: 2 }, "v2_term_ack");
  assert.match(r.calls.submit.at(-1)[1], new RegExp("^\\[image: [^\\n]+term-images[^\\n]+\\.png\\]\\n\\[file: " + a.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\]\\nboth$"));
  await r.ask({ type: "v2_term_send", id: "t1", files: [a.id], rid: 3 }, "v2_term_ack");
  assert.equal(r.calls.submit.at(-1)[1], "[file: " + a.path + "]", "a file alone is a message");
  const n = r.calls.submit.length, other = r.files.save("new", "x.txt", Buffer.from("x"));
  for (const files of [[other.id], ["t1/../../etc/passwd"], ["t1/1700000000000-abcdef-gone.txt"], "t1/x", Array(11).fill(a.id)]) {
    const e = await r.ask({ type: "v2_term_send", id: "t1", text: "x", files, rid: 9 }, "v2_term_ack"); assert.equal(e.type, "v2_term_error", JSON.stringify(files)); assert.equal(e.code, "bad_request");
  }
  const e = await r.ask({ type: "v2_term_send", id: "t1", text: "/compact", files: [a.id], rid: 10 }, "v2_term_ack"); assert.equal(e.type, "v2_term_error"); assert.match(e.error, /cannot carry files/);
  assert.equal(r.calls.submit.length, n, "nothing was typed for a refused message");
});

test("create with files: New chat's uploads move into the new chat's folder and the first message names them; a missing one makes no terminal", async (t) => {
  const r = rig(); t.after(() => { r.bridge.stop && r.bridge.stop(); fs.rmSync(r.dir, { recursive: true, force: true }); });
  const a = r.files.save("new", "brief.md", Buffer.from("# brief"));
  const c = await r.ask({ type: "v2_term_create", project: "probe", account: "default", text: "follow the brief", files: [a.id], rid: 1 }, "v2_term_created");
  assert.equal(c.type, "v2_term_created", JSON.stringify(c));
  const tid = c.terminal.id, want = path.join(r.dir, "term-files", tid, path.basename(a.path));
  for (let i = 0; i < 100 && !r.calls.submit.length; i++) await new Promise((res) => setTimeout(res, 10));
  assert.deepEqual(r.calls.submit[0], [tid, "[file: " + want + "]\nfollow the brief"]);
  assert.ok(fs.existsSync(want) && !fs.existsSync(a.path), "moved, not copied");
  const before = r.calls.create.length;
  const e = await r.ask({ type: "v2_term_create", project: "probe", account: "default", text: "x", files: [a.id], rid: 2 }, "v2_term_created");
  assert.equal(e.type, "v2_term_error"); assert.equal(r.calls.create.length, before, "refused before a terminal was made");
});

// ---- the route, on the real server
const { startServer, request, ID } = require("./helpers/server");
test("HTTP: POST /api/v2/term-files saves the bytes behind the write guard; names made safe, bad chats refused, 25 MB limit, empty refused; remove deletes only ids of its shape", async (t) => {
  const { port, data } = await startServer(t, { prefix: "byx-tf-" });
  const up = (q, body, extra = {}) => request(port, "POST", "/api/v2/term-files?" + q, { ...ID, "content-type": "application/octet-stream", "x-byx": "1", origin: "http://127.0.0.1:" + port, ...extra }, body);
  const ok = await up("chat=new&name=" + encodeURIComponent("../../My Report.pdf"), Buffer.from("%PDF-1.7 demo"));
  assert.equal(ok.status, 200, ok.body); assert.equal(ok.json.ok, true); assert.equal(ok.json.file.name, "My_Report.pdf"); assert.equal(ok.json.file.size, 13);
  assert.match(ok.json.file.id, /^new\/\d+-[0-9a-f]{6}-My_Report\.pdf$/); assert.ok(!("path" in ok.json.file), "the page gets the id, not the path");
  const onDisk = path.join(data, "term-files", ok.json.file.id); assert.equal(fs.readFileSync(onDisk, "utf8"), "%PDF-1.7 demo");
  // the write guard: the content type, X-Byx, the identity
  assert.equal((await up("chat=new&name=a.txt", "x", { "content-type": "application/json" })).status, 403, "JSON is not an upload");
  assert.equal((await up("chat=new&name=a.txt", "x", { "x-byx": "" })).status, 403);
  assert.equal((await up("chat=new&name=a.txt", "x", { "tailscale-user-login": "evil@example.com" })).status, 403);
  assert.equal((await request(port, "GET", "/api/v2/term-files", ID)).status, 405);
  for (const c of ["..%2Fx", "t1%2F..", "", "T1"]) assert.equal((await up("chat=" + c + "&name=a.txt", "x")).status, 400, c);
  const none = await up("chat=t9&name=a.txt", "x"); assert.deepEqual([none.status, none.json.code], [404, "no_such_terminal"]);
  const empty = await up("chat=new&name=a.txt", ""); assert.equal(empty.status, 400); assert.match(empty.json.error, /empty/);
  const big = await up("chat=new&name=big.bin", Buffer.alloc(25 * 1024 * 1024 + 1)); assert.equal(big.status, 413); assert.match(big.json.error, /limit is 25 MB a file/);
  const names = fs.readdirSync(path.join(data, "term-files", "new")); assert.equal(names.length, 1, "nothing else was saved: " + names);
  assert.ok(!fs.existsSync(path.join(data, "My_Report.pdf")) && !fs.existsSync(path.join(path.dirname(data), "My Report.pdf")));
  const rm = (id) => request(port, "POST", "/api/v2/term-files/remove", { ...ID, "content-type": "application/json", "x-byx": "1", origin: "http://127.0.0.1:" + port }, JSON.stringify({ id }));
  assert.equal((await rm("new/../../token")).status, 404); assert.equal((await rm(ok.json.file.id)).status, 200); assert.ok(!fs.existsSync(onDisk));
});
