// glm in a Claude Code terminal: Z.ai's Anthropic-compatible endpoint, its own config folder, never swapped or moved.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const ACC = require("../accounts");
const { createTerminals } = require("../terminals");
const { createMover } = require("../terminal-move");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "glm-t-"));
function fakePty() { const spawned = []; return { spawned, spawn(file, args, opts) { const h = { file, args, opts }; h.p = { pid: 4000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write() {} }; spawned.push(h); return h.p; } }; }
const mk = (dir, env, pty) => createTerminals({ pty, claudeBin: "C:\\fake\\claude.exe", dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir, ...env } });

test("accounts: glm can run in a terminal (own folder, Z.ai endpoint, key from the first variable that is set) but is not a Claude account", () => {
  assert.equal(ACC.canTerminal("glm"), true); assert.equal(ACC.canTerminal("nobody"), false); assert.equal(ACC.isClaude("glm"), false);
  assert.deepEqual(ACC.terminalIds(), ["spare", "work", "personal", "glm"]); assert.ok(!ACC.claudeIds().includes("glm"), "pools, guards and moves never see glm");
  assert.equal(ACC.terminalDir("glm", "C:\\h"), path.join("C:\\h", ".claude-glm")); assert.equal(ACC.terminalDir("work", "C:\\h"), path.join("C:\\h", ".claude-work")); assert.equal(ACC.terminalDir("glm", ""), null);
  assert.deepEqual(ACC.terminalEnv("work", { ZAI_API_KEY_1: "k" }), { env: {} }, "Claude accounts need nothing extra");
  const e = ACC.terminalEnv("glm", { ZAI_API_KEY: "second", ZAI_API_KEY_1: " first " }).env;
  assert.equal(e.ANTHROPIC_BASE_URL, "https://api.z.ai/api/anthropic"); assert.equal(e.ANTHROPIC_AUTH_TOKEN, "first");
  assert.equal(e.ANTHROPIC_DEFAULT_HAIKU_MODEL, "glm-5.3-flash"); assert.equal(e.ANTHROPIC_DEFAULT_SONNET_MODEL, "glm-5.3"); assert.equal(e.ANTHROPIC_DEFAULT_OPUS_MODEL, "glm-5.3");
  assert.match(ACC.terminalEnv("glm", {}).error, /ZAI_API_KEY_1/);
  assert.equal(ACC.configDir("glm", "C:\\h"), null, "configDir stays Claude-only");
});

test("terminals: a glm terminal gets the Z.ai environment after the usual cleaning, its own prepared config folder, and no Claude key leaks in", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty();
  const m = mk(dir, { ZAI_API_KEY_1: "zk", ANTHROPIC_API_KEY: "sk-ant-secret", ANTHROPIC_BASE_URL: "http://evil", CLAUDE_CONFIG_DIR: "C:\\other" }, pty);
  m.create({ cwd, name: "g", model: "haiku", permissionMode: "acceptEdits", account: "glm", source: "workflow" });
  const o = pty.spawned[0].opts.env;
  assert.equal(o.ANTHROPIC_BASE_URL, "https://api.z.ai/api/anthropic"); assert.equal(o.ANTHROPIC_AUTH_TOKEN, "zk"); assert.equal(o.ANTHROPIC_API_KEY, undefined, "the Claude API key is still stripped");
  assert.equal(o.CLAUDE_CONFIG_DIR, path.join(dir, ".claude-glm")); assert.equal(o.ANTHROPIC_DEFAULT_HAIKU_MODEL, "glm-5.3-flash");
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, ".claude-glm", ".claude.json"), "utf8")); assert.equal(cfg.hasCompletedOnboarding, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".claude-glm", "settings.json"), "utf8")).skipDangerousModePermissionPrompt, true, "no one-time bypass-mode question on the first start");
  // an existing file is left alone
  fs.writeFileSync(path.join(dir, ".claude-glm", ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, mine: 1 }));
  m.create({ cwd, name: "g2", account: "glm" }); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".claude-glm", ".claude.json"), "utf8")).mine, 1);
  // a Claude terminal gets none of it
  m.create({ cwd, name: "c", account: "work" }); const c = pty.spawned[2].opts.env;
  assert.equal(c.ANTHROPIC_AUTH_TOKEN, undefined); assert.equal(c.ANTHROPIC_BASE_URL, undefined); assert.equal(c.CLAUDE_CONFIG_DIR, path.join(dir, ".claude-work"));
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("terminals: no Z.ai key means a clear refusal before anything starts", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty);
  assert.throws(() => m.create({ cwd, account: "glm" }), (e) => e.noRetry && /needs a Z\.ai key/.test(e.message));
  assert.equal(pty.spawned.length, 0); assert.deepEqual(m.list(), [], "no half-made terminal is left");
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("move: a glm conversation is never moved onto a Claude account", async () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, { ZAI_API_KEY_1: "zk" }, pty);
  const t = m.create({ cwd, name: "g", account: "glm" });
  const mover = createMover({ terms: m, log: () => {} });
  await assert.rejects(() => mover.move(t.id, "work", { reason: "user" }), (e) => e.code === "bad_request" && /cannot move to a Claude account/.test(e.message));
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});
