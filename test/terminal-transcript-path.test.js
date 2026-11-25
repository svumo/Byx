"use strict";
// A stopped row's session file is found where Claude Code keeps it (<config dir>/projects/<the folder, non-alphanumerics as "-">/<sid>.jsonl) when no hook event of this
// machine names it: a row imported from another computer, or carried over from Windows to Linux (its old events name a C:\ path). An old event that names a folder that
// is not on this machine does not replace a session file that is there; a live session's new file (its folder is there) does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../terminals");
const { createStatus } = require("../src/terminals/status.ts");

const SID = "0b5e6a3c-1111-4222-8333-944445555666";
function fixture({ withFile = true, account = "work", sid = SID } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "byx-trp-")), data = path.join(root, "data"), cfg = path.join(root, "cfg"), cwd = path.join(root, "my proj.x");
  fs.mkdirSync(data, { recursive: true }); fs.mkdirSync(cwd, { recursive: true });
  const file = path.join(cfg, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), sid + ".jsonl");
  if (withFile) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ type: "user", message: { role: "user", content: "hi" } }) + "\n"); }
  fs.writeFileSync(path.join(data, "terminals.json"), JSON.stringify({ v: 1, terminals: [{ id: "t7", name: "carried over", cwd, sid, account, createdAt: 1 }] }));
  const m = createTerminals({ pty: { spawn() { throw new Error("nothing is started in this test"); } }, claudeBin: process.execPath, dataDir: data, accountDir: () => cfg, pollMs: 20, env: { PATH: "", HOME: root, USERPROFILE: root } });
  return { root, m, file, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("a stopped Claude row with no events of its own gets its session file from the account's config folder", (t) => {
  const F = fixture(); t.after(F.cleanup);
  assert.equal(F.m.get("t7").transcript, F.file);
});

test("no session file there: the row keeps no path (nothing is invented)", (t) => {
  const F = fixture({ withFile: false }); t.after(F.cleanup);
  assert.equal(F.m.get("t7").transcript, null);
});

test("a sid that is not a conversation id is never joined into a path", (t) => {
  const F = fixture({ sid: "../../etc/passwd" }); t.after(F.cleanup);
  assert.equal(F.m.get("t7").transcript, null);
});

test("an old event naming another machine's path does not replace the file that is here; a live session's new file does", (t) => {
  const F = fixture(); t.after(F.cleanup);
  const term = F.m.get("t7");
  const S = createStatus({ get: () => term, agentOf: () => ({ adoptsSid: true }), notify() {}, info: () => ({}), persist() {}, log() {} });
  const elsewhere = process.platform === "win32" ? "/home/someone/.claude/projects/-home-someone-p/" + SID + ".jsonl" : "C:\\Users\\someone\\.claude\\projects\\C--Users-someone-p\\" + SID + ".jsonl";
  S.onEvent(term, { hook_event_name: "SessionStart", session_id: SID, transcript_path: elsewhere });
  assert.equal(term.transcript, F.file, "the stale path from the old events is ignored");
  const fresh = path.join(path.dirname(F.file), "11111111-2222-4333-8444-555555555555.jsonl");      // not written yet, but in a folder that is here
  S.onEvent(term, { hook_event_name: "SessionStart", session_id: SID, transcript_path: fresh });
  assert.equal(term.transcript, fresh, "a live session's own file is taken even before it exists");
});
