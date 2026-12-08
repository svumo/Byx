// Byx Desktop's first run, the engine side (src/desktop/clis.ts, GET /api/v2/clis): which of claude, codex and copilot are on this computer and their versions. It only looks:
// a batch shim is never run, a binary is run as `<bin> --version` without a shell in a scrubbed environment, nothing is installed, and no path leaves the engine.
// The route exists on both profiles: Desktop's first run, and a Server's "CLIs on this Server" list (behind the Server's sign-in like every route).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const C = require("../src/desktop/clis.ts");
const { startServer, startDesktop, request, ID } = require("./helpers/server");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-clis-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (f, s, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); if (mode) fs.chmodSync(f, mode); return f; };

test("parseVersion: the first x.y.z of a --version answer, else null", () => {
  assert.equal(C.parseVersion("2.1.3 (Claude Code)\n"), "2.1.3");
  assert.equal(C.parseVersion("codex-cli 0.46.0"), "0.46.0");
  assert.equal(C.parseVersion("GitHub Copilot CLI 0.0.354-beta.1."), "0.0.354-beta.1");
  assert.equal(C.parseVersion("1.2"), null);
  assert.equal(C.parseVersion(""), null);
  assert.equal(C.parseVersion(undefined), null);
  assert.equal(C.parseVersion("x".repeat(5000) + " 1.2.3"), null, "only the start of a long answer is read");
});

test("npmVersion: an npm install's own package.json (a symlinked bin, or a Windows shim next to node_modules); another package's is not used", (t) => {
  const d = tmp(t);
  const pkg = path.join(d, "lib", "node_modules", "@openai", "codex");
  put(path.join(pkg, "package.json"), JSON.stringify({ name: "@openai/codex", version: "0.46.0" }));
  const js = put(path.join(pkg, "bin", "codex.js"), "#!/usr/bin/env node\n");
  fs.mkdirSync(path.join(d, "bin"));
  if (process.platform !== "win32") { fs.symlinkSync(js, path.join(d, "bin", "codex")); assert.equal(C.npmVersion(path.join(d, "bin", "codex"), "@openai/codex"), "0.46.0"); }
  const prefix = path.join(tmp(t), "npm");
  put(path.join(prefix, "node_modules", "@github", "copilot", "package.json"), JSON.stringify({ name: "@github/copilot", version: "0.0.354" }));
  const shim = put(path.join(prefix, "copilot.cmd"), "@echo off\r\n");
  assert.equal(C.npmVersion(shim, "@github/copilot"), "0.0.354");
  assert.equal(C.npmVersion(shim, "@openai/codex"), null, "a package of another name is not this CLI's");
  assert.equal(C.npmVersion(path.join(d, "nowhere", "claude"), "@anthropic-ai/claude-code"), null);
});

test("versionOf: a batch shim is never run; a binary runs --version without a shell, in a scrubbed environment, with a time limit", async (t) => {
  const d = tmp(t), runs = [];
  const execFile = async (file, args, o) => { runs.push({ file, args, o }); return "2.1.3 (Claude Code)"; };
  const env = { PATH: "/usr/bin", HOME: d, BYX_LAUNCH_SECRET: "s".repeat(40), BYX_ALLOWED: "x", TAILSCALE_AUTHKEY: "k" };
  assert.equal(await C.versionOf(put(path.join(d, "claude.cmd"), "@echo off"), "claude", { env, execFile }), null);
  assert.equal(await C.versionOf(put(path.join(d, "claude.BAT"), "@echo off"), "claude", { env, execFile }), null);
  assert.equal(runs.length, 0, "no .cmd or .bat is run");
  assert.equal(await C.versionOf(path.join(d, "claude"), "claude", { env, execFile }), "2.1.3");
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].args, ["--version"]);
  assert.equal(runs[0].o.shell, false);
  assert.ok(runs[0].o.timeout > 0 && runs[0].o.timeout <= 10000);
  assert.deepEqual(Object.keys(runs[0].o.env).sort(), ["HOME", "PATH"], "no BYX_* (the launch secret above all) or TAILSCALE_* reaches the CLI");
  assert.equal(await C.versionOf(path.join(d, "claude"), "claude", { env, execFile: async () => { throw new Error("ETIMEDOUT"); } }), null, "a CLI that does not answer has no version");
});

test("createCliCheck: the three CLIs in order, kept for a minute, Check again looks again (at most every 2 s), calls share one look, no path in the answer", async () => {
  let clock = 1000, looks = 0, finds = 0;
  const bins = { claude: "/opt/x/claude", codex: null, copilot: "/opt/x/copilot.cmd" };
  const find = Object.fromEntries(C.KINDS.map((k) => [k, () => { finds++; return bins[k]; }]));
  const version = async (bin) => { looks++; await new Promise((r) => setTimeout(r, 5)); return bin.endsWith(".cmd") ? null : "2.1.3"; };
  const chk = C.createCliCheck({ find, version, now: () => clock });
  const [a, b] = await Promise.all([chk.status(), chk.status()]);
  assert.deepEqual(a, { clis: [{ kind: "claude", found: true, version: "2.1.3" }, { kind: "codex", found: false, version: null }, { kind: "copilot", found: true, version: null }] });
  assert.deepEqual(b, a); assert.equal(looks, 2, "two found CLIs, one look shared by both callers");
  assert.ok(!JSON.stringify(a).includes("/opt/x"), "no path leaves the engine");
  clock += 1000; await chk.status({ fresh: true }); assert.equal(looks, 2, "Check again within 2 s gives the last answer");
  clock += 1500; bins.codex = "/opt/x/codex"; const c = await chk.status({ fresh: true });
  assert.equal(c.clis[1].found, true, "Check again finds a CLI installed meanwhile");
  clock += 30000; await chk.status(); assert.equal(looks, 5, "kept for a minute");
  clock += 60000; await chk.status(); assert.equal(looks, 8);
  const broken = C.createCliCheck({ find: { claude: () => { throw new Error("boom"); }, codex: () => "/x/codex", copilot: () => null }, version: async () => { throw new Error("no"); }, now: () => clock });
  assert.deepEqual((await broken.status()).clis.map((x) => [x.kind, x.found, x.version]), [["claude", false, null], ["codex", true, null], ["copilot", false, null]]);
  assert.ok(finds > 0);
});

test("createCliCheck: while a CLI is missing the answer is kept only FRESH_GAP_MS, so a CLI installed meanwhile shows without Check again", async () => {
  let clock = 1000, finds = 0, copilot = null;
  const find = { claude: () => { finds++; return "/x/claude"; }, codex: () => "/x/codex", copilot: () => copilot };
  const chk = C.createCliCheck({ find, version: async () => "1.0.0", now: () => clock });
  assert.equal((await chk.status()).clis[2].found, false);
  clock += C.FRESH_GAP_MS - 1; await chk.status(); assert.equal(finds, 1, "calls closer together than FRESH_GAP_MS look once");
  copilot = "/x/copilot"; clock += 1;
  assert.equal((await chk.status()).clis[2].found, true);
  assert.equal(finds, 2);
  clock += 30000; await chk.status(); assert.equal(finds, 2, "all three found: kept for CACHE_MS");
});

// Stand-ins for claude and codex. Elsewhere: an sh script that answers --version, and an npm install's symlinked bin. Windows: a .cmd shim each, as npm writes them,
// with the package in node_modules beside it (a shim is never run, so both versions come from package.json there).
function standIns(d) {
  if (process.platform === "win32") {
    const shim = (name, pkg, version) => { put(path.join(d, name, "node_modules", ...pkg.split("/"), "package.json"), JSON.stringify({ name: pkg, version })); return put(path.join(d, name, name + ".cmd"), "@echo off\r\nexit /b 3\r\n"); };
    return { claude: shim("claude", "@anthropic-ai/claude-code", "2.1.3"), codex: shim("codex", "@openai/codex", "0.46.0") };
  }
  const claude = put(path.join(d, "native", "claude"), "#!/bin/sh\necho '2.1.3 (Claude Code)'\n", 0o755);
  const pkg = path.join(d, "npm", "lib", "node_modules", "@openai", "codex");
  put(path.join(pkg, "package.json"), JSON.stringify({ name: "@openai/codex", version: "0.46.0" }));
  const js = put(path.join(pkg, "bin", "codex.js"), "#!/bin/sh\nexit 3\n", 0o755);
  const codex = path.join(d, "npm", "bin", "codex");
  fs.mkdirSync(path.dirname(codex), { recursive: true }); fs.symlinkSync(js, codex);
  return { claude, codex };
}

test("GET /api/v2/clis on the desktop profile: found with the version, not found, no path; a Server has no such route", async (t) => {
  const d = tmp(t), bins = standIns(d);
  const desk = await startDesktop(t, { prefix: "byx-clis-d-", env: { BYX_UI_ORIGIN: "tauri://localhost", BYX_CLAUDE_BIN: bins.claude, BYX_CODEX_BIN: bins.codex, BYX_COPILOT_BIN: undefined } });
  const app = { origin: "tauri://localhost", "x-byx-launch": desk.secret };
  const r = await request(desk.port, "GET", "/api/v2/clis", app);
  assert.equal(r.status, 200); assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.clis.map((c) => c.kind), ["claude", "codex", "copilot"]);
  assert.deepEqual(r.json.clis[0], { kind: "claude", found: true, version: "2.1.3" });
  assert.deepEqual(r.json.clis[1], { kind: "codex", found: true, version: "0.46.0" }, "an npm install's version comes from its package.json (the bin is not run)");
  assert.equal(typeof r.json.clis[2].found, "boolean");
  assert.ok(!r.body.includes(d) && !r.body.includes(desk.home), "no path leaves the engine");
  assert.equal((await request(desk.port, "GET", "/api/v2/clis?fresh=1", app)).status, 200);
  assert.equal((await request(desk.port, "GET", "/api/v2/clis", { origin: "tauri://localhost" })).status, 403, "behind the launch secret like every route");
  assert.ok(r.json.os === "win" || r.json.os === "unix", "the engine says its own OS family, for the install command");
  const srv = await startServer(t, { prefix: "byx-clis-s-" });
  const s = await request(srv.port, "GET", "/api/v2/clis", ID);
  assert.equal(s.status, 200, "a Server lists its own CLIs too");
  assert.deepEqual(s.json.clis.map((c) => c.kind), ["claude", "codex", "copilot"]);
  assert.equal(s.json.os, process.platform === "win32" ? "win" : "unix");
  assert.ok(!s.body.includes(srv.home || "/nonexistent-home"), "no path leaves the Server either");
  assert.notEqual((await request(srv.port, "GET", "/api/v2/clis", {})).status, 200, "not without the Server's sign-in");
  assert.equal((await request(srv.port, "GET", "/api/v2/logins", ID)).status, 200, "(the same caller reaches the Server's other routes)");
});
