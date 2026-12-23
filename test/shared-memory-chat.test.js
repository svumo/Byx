// Project memory at a chat's start, through the real server (v2/shared-setup.js linkMemory, called from server.js's sharedArgs before the CLI is run).
// A test server's home is under the OS temp folder, and linkMemory skips a chat whose folder is under it. So this server gets a temp folder of its own (TMPDIR),
// which the home is not under. The CLI is a stand-in (BYX_CLAUDE_BIN) that writes down, at its own start, what the accounts' memory folders are.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { startServer, waitFor } = require("./helpers/server");
const { slugOf } = require("../v2/claude-memory");

const J = { "x-byx": "1", "content-type": "application/json" };
const SKIP = process.platform === "win32" && "the stand-in CLI is a script with a #! line";

test("starting a chat in a git worktree links the main repo's memory folder of that account before the CLI runs", { skip: SKIP, timeout: 60000 }, async (t) => {
  const s = await startServer(t, { prefix: "byx-mem-",
    env: (home) => ({ BYX_CLAUDE_BIN: path.join(home, "fake-claude"), BYX_SHARED: path.join(home, "shared"), BYX_TMUX: "0", TMPDIR: path.join(home, "ostmp"), TMP: path.join(home, "ostmp"), TEMP: path.join(home, "ostmp") }),
    setup(home) {
      for (const d of ["ostmp", "shared", "byx-memory"]) fs.mkdirSync(path.join(home, d));
      // (test only: a stand-in for claude) it lists projects/*/memory of both Claude accounts the moment it starts, then stays up like a chat
      fs.writeFileSync(path.join(home, "fake-claude"), "#!/usr/bin/env node\n" + [
        "const fs = require('fs'), path = require('path'), home = __dirname, out = {};",
        "for (const f of ['.claude', '.claude-work']) { out[f] = {}; let names = []; try { names = fs.readdirSync(path.join(home, f, 'projects')); } catch {}",
        "  for (const n of names) { const m = path.join(home, f, 'projects', n, 'memory'); try { out[f][n] = fs.lstatSync(m).isSymbolicLink() ? fs.readlinkSync(m) : 'not a link'; } catch { out[f][n] = 'missing'; } } }",
        "fs.writeFileSync(path.join(home, 'seen.json.tmp'), JSON.stringify(out)); fs.renameSync(path.join(home, 'seen.json.tmp'), path.join(home, 'seen.json'));",
        "setInterval(() => {}, 1000);",
      ].join("\n") + "\n");
      fs.chmodSync(path.join(home, "fake-claude"), 0o755);
      // the main checkout <projects>/app and a linked worktree of it beside it, <projects>/app-wt (a worktree directly under the projects folder is a project)
      const main = path.join(home, "none", "app"), wt = path.join(home, "none", "app-wt"), gd = path.join(main, ".git", "worktrees", "app-wt");
      fs.mkdirSync(gd, { recursive: true }); fs.mkdirSync(wt);
      fs.writeFileSync(path.join(main, ".git", "HEAD"), "ref: refs/heads/main\n"); fs.writeFileSync(path.join(gd, "HEAD"), "ref: refs/heads/feature\n"); fs.writeFileSync(path.join(gd, "commondir"), "../..\n"); fs.writeFileSync(path.join(wt, ".git"), "gitdir: " + gd + "\n");
    } });
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "add", kind: "claude", label: "Work" }))).json.account.id, "work");
  const on = await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "set", enabled: true, items: { memory: true } }));
  assert.equal(on.status, 200, JSON.stringify(on.json)); assert.equal(on.json.view.memory.available, true);
  assert.equal(fs.existsSync(path.join(s.home, ".claude-work", "projects")), false, "nothing is linked before a chat starts");
  const term = await s.req("POST", "/api/terminals/new", J, JSON.stringify({ project: "app-wt", account: "work", name: "t" }));
  assert.equal(term.status, 200, JSON.stringify(term.json) + "\n" + s.output());
  const seen = await waitFor(() => { try { return JSON.parse(fs.readFileSync(path.join(s.home, "seen.json"), "utf8")); } catch { return null; } }, 30000);
  assert.ok(seen, "the stand-in CLI started\n" + s.output());
  const slug = slugOf(path.join(s.home, "none", "app")), hub = path.join(s.home, "byx-memory", slug);
  assert.deepEqual(seen[".claude-work"], { [slug]: hub }, "the main repo's project, not the worktree's, already a link when the CLI started");
  assert.deepEqual(seen[".claude"], {}, "the other account is not touched");
  assert.ok(fs.statSync(hub).isDirectory()); assert.deepEqual(fs.readdirSync(path.join(s.home, "byx-memory")), [slug]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(s.data, "shared-setup.json"), "utf8")).memoryLinks.work), [slug], "and it is written down as a link Byx made");
});
