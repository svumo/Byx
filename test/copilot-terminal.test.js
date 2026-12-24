// Copilot CLI in a terminal: launch flags, environment, interrupt key, readiness, events and the usage totals.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals, copilotReady, copilotStats, copilotEnv } = require("../server/terminals");
const OPS = require("../v2/term-ops");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cop-t-"));
function fakePty() { const spawned = []; return { spawned, spawn(file, args, opts) { const h = { file, args, opts, wrote: [] }; h.p = { pid: 5000 + spawned.length, onData() {}, onExit() {}, resize() {}, kill() {}, write(d) { h.wrote.push(d); } }; spawned.push(h); return h.p; } }; }
const mk = (dir, env, pty) => createTerminals({ allowBypass: true, pty, claudeBin: "C:\\fake\\claude.exe", copilotBin: "C:\\fake\\copilot.cmd", dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", env: { PATH: "x", USERPROFILE: dir, ...env } });

test("copilot launch: its own binary, session id, no auto-update, mode and model as flags, COPILOT_HOME, host GitHub tokens not passed on", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty();
  const m = mk(dir, { GH_TOKEN: "ghp_x", GITHUB_TOKEN: "ghp_y", COPILOT_GITHUB_TOKEN: "keep", COPILOT_HOME: "C:\\other" }, pty);
  const t = m.create({ cwd, name: "c", account: "copilot", model: "claude-opus-5.5", permissionMode: "plan" });
  const h = pty.spawned[0];
  assert.equal(h.file, "C:\\fake\\copilot.cmd");
  assert.deepEqual(h.args.slice(0, 3), ["--no-auto-update", "--session-id", t.sid]);
  assert.ok(h.args.includes("--model") && h.args.includes("claude-opus-5.5")); assert.deepEqual(h.args.slice(h.args.indexOf("--mode"), h.args.indexOf("--mode") + 2), ["--mode", "plan"]);
  assert.ok(!h.args.includes("--settings") && !h.args.includes("--permission-mode"), "no Claude flags");
  assert.ok(h.args.includes("--add-dir") && h.args.some((a) => /term-images$/.test(a)));
  assert.equal(h.opts.env.COPILOT_HOME, path.join(dir, ".copilot")); assert.equal(h.opts.env.GH_TOKEN, undefined); assert.equal(h.opts.env.GITHUB_TOKEN, undefined); assert.equal(h.opts.env.COPILOT_GITHUB_TOKEN, "keep");
  assert.equal(h.opts.env.CLAUDE_CONFIG_DIR, undefined);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("copilot launch: auto = --model auto, bypass = --allow-all-tools, resume uses --resume=<id>; a stop sends Ctrl+C, not Esc", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), m = mk(dir, {}, pty);
  const t = m.create({ cwd, name: "c", account: "copilot", model: "auto", permissionMode: "bypassPermissions" });
  assert.equal(pty.spawned[0].args[pty.spawned[0].args.indexOf("--model") + 1], "auto"); assert.ok(pty.spawned[0].args.includes("--allow-all-tools"));
  m.kill(t.id); t.p = null; m.resume(t.id);
  assert.ok(pty.spawned[1].args.includes("--resume=" + t.sid));
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});

test("copilotReady needs the commands bar and the prompt, and not a running turn; copilotEnv strips only GH_TOKEN, GITHUB_TOKEN and COPILOT_HOME", () => {
  assert.equal(copilotReady(["❯ ", "Interactive · Manual Approval · / commands"]), true);
  assert.equal(copilotReady(["❯ ", "Working… ctrl+c interrupt · / commands"]), false);
  assert.equal(copilotReady(["Do you trust this folder?"]), false);
  assert.deepEqual(copilotEnv({ GH_TOKEN: "a", github_token: "b", COPILOT_HOME: "c", PATH: "p" }), { PATH: "p" });
});

test("copilotStats: sums usage records (cache split out) and keeps the last plain answer", () => {
  const dir = tmp(), f = path.join(dir, "events.jsonl"), L = (o) => JSON.stringify(o);
  fs.writeFileSync(f, [L({ type: "session.usage_record", data: { usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 600, cacheWriteTokens: 100 } } }),
    L({ type: "assistant.message", data: { content: "done", toolRequests: [] } })].join("\n") + "\n");
  const s = copilotStats(f); assert.deepEqual([s.input, s.output, s.cacheRead, s.cacheWrite, s.tokens, s.text], [300, 50, 600, 100, 450, "done"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("term-ops: Copilot offers auto, Sonnet 5.5 and Opus 5.5, no acceptEdits, and a stopped terminal takes a model change", () => {
  assert.equal(OPS.kindOf("copilot"), "copilot");
  assert.equal(OPS.checkModel("auto", "copilot").ok, true); assert.equal(OPS.checkModel("sonnet", "copilot").ok, false);
  assert.equal(OPS.checkMode("acceptEdits", true, "copilot").ok, false); assert.equal(OPS.checkMode("plan", true, "copilot").ok, true); assert.equal(OPS.checkMode("acceptEdits", true).ok, true);
  assert.equal(OPS.changeBlocked("model", "stopped", "copilot"), ""); assert.match(OPS.changeBlocked("model", "stopped", "default"), /Resume/);
  assert.match(OPS.changeBlocked("mode", "running", "copilot"), /Copilot is working/);
});

test("copilot: the commands bar means ready at once; the sign-in line marks it signed out and the terminal stays started; each change is told once", () => {
  const dir = tmp(), cwd = tmp(), pty = fakePty(), rows = { v: [] };
  const m = createTerminals({ pty, screen: () => ({ write() {}, resize() {}, dispose() {}, lines: () => rows.v }), copilotBin: "C:\\fake\\copilot.cmd", claudeBin: "C:\\fake\\claude.exe", dataDir: path.join(dir, "terms"), hookScript: "C:\\x\\terminal-hook.js", nodeBin: "C:\\node\\node.exe", pollMs: 1000000, env: { PATH: "x", USERPROFILE: dir } });
  const t = m.create({ cwd, name: "c", account: "copilot" }), told = [];
  m.attach(t.id, (msg) => { if (msg.type === "state") told.push([msg.info.status, msg.info.needsLogin]); });
  m._poll(); assert.equal(t.status, "starting", "nothing on the screen yet");
  rows.v = ["❯ ", "Interactive · Manual Approval · / commands"]; t.lastOutAt = Date.now(); m._poll();
  assert.equal(t.status, "idle", "no wait for a still screen"); assert.equal(t.sessionStarted, true);
  rows.v = ["Please use /login to sign in"]; t.lastOutAt = Date.now() + 1; m._poll();
  assert.deepEqual([t.status, t.sessionStarted, t.needsLogin], ["idle", true, true]);
  m._poll(); assert.equal(told.length, 2, "told once each"); assert.equal(told[0][0], "idle");
  rows.v = ["❯ ", "/ commands"]; t.lastOutAt = Date.now() + 2; m._poll(); assert.equal(t.needsLogin, false, "cleared when the screen moves on");
  m.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
});
