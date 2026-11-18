// The Memory screen through the real server.js: the identity gate in front of /api/v2/claude-memory, the write guard on POST,
// the default store folder (~/claude-memory) and the audit line an edit leaves on the Security screen.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { execFileSync } = require("child_process");
const { startServer, request, ID } = require("./helpers/server");

const HUB = "C--Users-alex-Documents-github-pi-web";
const call = (port, method, p, { headers = ID, body } = {}) => {
  const data = body === undefined ? null : JSON.stringify(body);
  return request(port, method, p, { ...headers, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) }, data);
};
const W = { ...ID, "x-pi-web": "1" };

test("server: gate, list, edit with the write guard, stale edit refused, audit entry, git history", async (t) => {
  const { port, home } = await startServer(t, {
    prefix: "piweb-cmem-",
    setup(home) {
      const store = path.join(home, "claude-memory");
      fs.mkdirSync(path.join(store, HUB), { recursive: true });
      fs.writeFileSync(path.join(store, HUB, "usage-guard.md"), "---\nname: Usage guard\ndescription: how the guard works\n---\n\nalpha\n");
      fs.writeFileSync(path.join(store, HUB, "MEMORY.md"), "- [Usage guard](usage-guard.md) - how the guard works\n");
      const git = (...a) => execFileSync("git", ["-C", store, "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore", windowsHide: true });
      git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "seed");
    },
  });
  // 1. no identity: refused before the route runs
  const anon = await call(port, "GET", "/api/v2/claude-memory", { headers: {} }); assert.ok(anon.status === 401 || anon.status === 403, "anonymous gets " + anon.status);
  // 2. list + notes + note
  const l = await call(port, "GET", "/api/v2/claude-memory"); assert.equal(l.status, 200); assert.equal(l.json.available, true); assert.equal(l.json.hubs[0].id, HUB); assert.equal(l.json.hubs[0].title, "pi-web"); assert.equal(l.json.hubs[0].notes, 2);
  const note = await call(port, "GET", `/api/v2/claude-memory/note?hub=${HUB}&file=usage-guard.md`); assert.equal(note.status, 200); assert.match(note.json.text, /alpha/);
  // 3. a POST without the write header is refused and changes nothing
  const body = { op: "save", hub: HUB, file: "usage-guard.md", text: "---\nname: Usage guard\ndescription: edited\n---\n\nbeta\n", base: note.json.hash };
  const noGuard = await call(port, "POST", "/api/v2/claude-memory/note", { headers: ID, body }); assert.equal(noGuard.status, 403);
  assert.match(fs.readFileSync(path.join(home, "claude-memory", HUB, "usage-guard.md"), "utf8"), /alpha/);
  // 4. with the guard: saved and committed
  const ok = await call(port, "POST", "/api/v2/claude-memory/note", { headers: W, body }); assert.equal(ok.status, 200, JSON.stringify(ok.json)); assert.equal(ok.json.committed, true);
  assert.match(execFileSync("git", ["-C", path.join(home, "claude-memory"), "log", "-1", "--pretty=%s"], { encoding: "utf8", windowsHide: true }), /edit .*usage-guard\.md by me@x\.com/);
  // 5. the same (now stale) base is refused with the current hash
  const stale = await call(port, "POST", "/api/v2/claude-memory/note", { headers: W, body }); assert.equal(stale.status, 409); assert.equal(stale.json.current, ok.json.hash);
  // 6. the edit is on the Security screen's audit log
  const sec = await call(port, "GET", "/api/v2/security"); assert.equal(sec.status, 200);
  assert.ok(sec.json.audit.some((e) => e.kind === "memory" && e.what === `Edited memory note ${HUB}/usage-guard.md`), "audit has the edit");
  // 7. history over HTTP
  const h = await call(port, "GET", `/api/v2/claude-memory/history?hub=${HUB}&file=usage-guard.md`); assert.equal(h.json.history.length, 2);
});

test("server: with no store folder the route answers available:false (a host that has not set up memory yet)", async (t) => {
  const { port } = await startServer(t, { prefix: "piweb-cmem0-" });
  const l = await call(port, "GET", "/api/v2/claude-memory"); assert.equal(l.status, 200); assert.equal(l.json.available, false); assert.deepEqual(l.json.hubs, []);
});
