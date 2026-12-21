// The chat history read (server/chat-folders.js): which folders Claude Code and Codex chats ran in, from the first few KB of each session file.
"use strict";
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { chatFolders, HEAD_BYTES } = require("../server/chat-folders");
const { discoverProjects } = require("../server/discover");

const tmp = (t) => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "chats-"))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (file, text = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const line = (o) => JSON.stringify(o) + "\n";

function fixture(t) {
  const home = tmp(t), dirs = {};
  for (const n of ["one", "two", "three", "far", "gone"]) { dirs[n] = path.join(home, "work", n); if (n !== "gone") fs.mkdirSync(dirs[n], { recursive: true }); }
  put(path.join(home, ".claude", "projects", "a", "s1.jsonl"), "not json\n{broken\n" + line({ type: "user", cwd: dirs.one, timestamp: "2026-05-01T00:00:00Z", message: { content: "SECRET PROMPT" } }));
  put(path.join(home, ".claude-x", "settings.json"), "{}");
  put(path.join(home, ".claude-x", "projects", "b", "s2.jsonl"), line({ cwd: dirs.two }));
  put(path.join(home, ".claude-x", "projects", "b", "s3.jsonl"), line({ cwd: dirs.gone }));
  // a session_meta line longer than what is read: the folder is in its first part
  put(path.join(home, ".codex", "sessions", "2026", "05", "01", "rollout-1.jsonl"), line({ timestamp: "2026-05-01T00:00:00Z", type: "session_meta", payload: { id: "x", cwd: dirs.three, instructions: "y".repeat(HEAD_BYTES * 2) } }));
  // a folder named only past the first few KB is never seen
  put(path.join(home, ".claude", "projects", "a", "s4.jsonl"), line({ type: "summary", summary: "z".repeat(HEAD_BYTES) }) + line({ cwd: dirs.far }));
  for (const f of [".claude/.credentials.json", ".claude/.claude.json", ".claude-x/.credentials.json", ".codex/auth.json"]) put(path.join(home, f), '{"token":"NEVER"}');
  return { home, dirs };
}

test("folders come from the first few KB of Claude Code and Codex session files; bad lines are skipped; nothing but folder, time and count is kept", (t) => {
  const { home, dirs } = fixture(t), opened = [], real = { open: fs.openSync, read: fs.readFileSync };
  t.after(() => { fs.openSync = real.open; fs.readFileSync = real.read; });
  fs.openSync = (p, ...a) => { opened.push(String(p)); return real.open(p, ...a); };
  fs.readFileSync = (p, ...a) => { opened.push(String(p)); return real.read(p, ...a); };
  const r = chatFolders([home]);
  fs.openSync = real.open; fs.readFileSync = real.read;
  assert.deepEqual(r.folders.map((f) => f.cwd).sort(), [dirs.gone, dirs.one, dirs.three, dirs.two].sort());
  assert.ok(r.folders.every((f) => JSON.stringify(Object.keys(f)) === '["cwd","at","chats"]' && f.at > 0));
  assert.ok(!/SECRET|NEVER/.test(JSON.stringify(r)));
  assert.deepEqual(r.sources, ["Claude Code history", "Codex history"]);
  assert.ok(opened.length >= 5 && opened.every((p) => p.endsWith(".jsonl")), "only session files are opened: " + opened.join(", "));
});

test("an unchanged file is read once; the file cap stops the read and says so", (t) => {
  const { home } = fixture(t), real = fs.openSync;
  t.after(() => { fs.openSync = real; });
  chatFolders([home]);
  let opens = 0; fs.openSync = (...a) => { opens++; return real(...a); };
  chatFolders([home]);
  assert.equal(opens, 0);
  fs.openSync = real;
  const r = chatFolders([home], { maxFiles: 2 });
  assert.equal(r.limitReached, true);
  assert.equal(r.folders.reduce((n, f) => n + f.chats, 0) <= 2, true);
});

test("merged with discovery: a gone folder is dropped, and a link to a folder is the same candidate", (t) => {
  const { home, dirs } = fixture(t), link = path.join(home, "link-to-one");
  fs.symlinkSync(dirs.one, link, "junction");
  put(path.join(home, ".claude", "projects", "c", "s9.jsonl"), line({ cwd: link }));
  const r = discoverProjects([], { home, homes: [home] });
  assert.deepEqual(r.candidates.map((c) => c.name).sort(), ["one", "three", "two"]);
  assert.equal(r.candidates.find((c) => c.name === "one").chats, 2);
});

test("a linked session file or projects folder is not followed", (t) => {
  const home = tmp(t), other = tmp(t);
  fs.mkdirSync(path.join(other, "p")); put(path.join(other, "p", "s.jsonl"), line({ cwd: other }));
  fs.mkdirSync(path.join(home, ".claude"));
  fs.symlinkSync(other, path.join(home, ".claude", "projects"), "junction");
  assert.deepEqual(chatFolders([home]).folders, []);
});

test("reads only session heads", (t) => {
  const home = tmp(t), other = tmp(t), big = "x".repeat(100 * 1024);
  const login = (...p) => path.join(home, ...p);
  for (const f of [".claude/.credentials.json", ".claude/config.json", ".claude/settings.json", ".claude-y/.credentials.json", ".codex/auth.json", ".codex/config.json", ".codex/settings.json"]) put(login(f), '{"token":"NEVER"}');
  const session = login(".claude", "projects", "x", "s1.jsonl"), rollout = login(".codex", "sessions", "2026", "01", "01", "rollout-1.jsonl");
  put(session, line({ cwd: home }));
  put(rollout, line({ type: "session_meta", payload: { cwd: home, instructions: big } }));
  put(login(".claude", "projects", "x", "agent-1.jsonl"), line({ cwd: home }));
  put(login(".claude", "projects", "x", "auth.json"), "{}");
  put(login(".codex", "sessions", "2026", "01", "01", "notes.jsonl"), line({ cwd: home }));
  put(login(".codex", "history.jsonl"), line({ cwd: home }));
  put(path.join(other, "p", "linked.jsonl"), line({ cwd: other }));
  fs.symlinkSync(other, login(".claude-y", "projects"), "junction");

  const opened = [], asked = [], real = { open: fs.openSync, read: fs.readSync, readFile: fs.readFileSync };
  const restore = () => { fs.openSync = real.open; fs.readSync = real.read; fs.readFileSync = real.readFile; };
  t.after(restore);
  const inHome = (p) => String(p).startsWith(home + path.sep) || String(p).startsWith(other + path.sep);
  fs.openSync = (p, ...a) => { opened.push(String(p)); return real.open(p, ...a); };
  fs.readFileSync = (p, ...a) => { if (inHome(p)) opened.push(String(p)); return real.readFile(p, ...a); };
  fs.readSync = (fd, buf, offset, length, position) => { asked.push(length); return real.read(fd, buf, offset, length, position); };
  chatFolders([home]);
  restore();

  assert.deepEqual(opened.sort(), [session, rollout].sort(), "only the two session files are opened: no login, settings, agent, other or linked file");
  assert.equal(asked.length, 2);
  assert.equal(Math.max(...asked), 16384, "the long rollout is read to 16 KB and no further");
});
