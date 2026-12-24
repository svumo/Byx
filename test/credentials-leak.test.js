// Library > Credentials, end to end with real terminals: a value loaded into a chat (a stand-in "op" on PATH, a stand-in agent that reports a hash of what it got) reaches
// that chat's process, and never: the disk under the data folder or the library folder, the log, Sync (sync-redact.js), the chat items and messages Byx sends
// (transcript-tail.ts, wire.ts), notifications (v2/push.js), or the tmux server's environment (global or the session's). Shown text has it masked, the terminal
// stream included (the agent prints it in two chunks). A credential that cannot be read leaves a one-line note and the chat starts anyway.
// tmux: Linux or macOS with tmux 3.2 or newer (skipped elsewhere); the node-pty path runs wherever the stand-in shell scripts do.
const { shortTmp } = require("./helpers/short-tmp");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process"), crypto = require("crypto");
const CRED = require("../server/credentials");
const MASK = require("../server/credential-mask");

const ROOT = path.join(__dirname, "..");
const POSIX = process.platform !== "win32";
const TMUX = POSIX ? require("../src/terminals/tmux.ts").findTmux(process.env) : null;
const tmuxOk = (() => { if (!TMUX) return false; try { const v = /tmux\s+(\d+)\.(\d+)/.exec(cp.execFileSync(TMUX, ["-V"], { encoding: "utf8" })); return !!v && (+v[1] > 3 || (+v[1] === 3 && +v[2] >= 2)); } catch { return false; } })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = "condition") { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(50); } }
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
function filesWith(dir, needle) {
  const hits = [];
  (function walk(d) { let names = []; try { names = fs.readdirSync(d); } catch { return; } for (const n of names) { const p = path.join(d, n); let st; try { st = fs.lstatSync(p); } catch { continue; } if (st.isDirectory()) walk(p); else if (st.isFile()) { try { if (fs.readFileSync(p).includes(needle)) hits.push(p); } catch { /* gone */ } } } })(dir);
  return hits;
}

function setup(t, { tmux }) {
  MASK._reset();
  const VALUE = "leak-Check-" + crypto.randomBytes(9).toString("hex");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-credleak-")), data = path.join(dir, "data"), lib = path.join(dir, "byx-library"), bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(data, { recursive: true });
  // the stand-in 1Password CLI (test only): one item has VALUE, anything else is "isn't an item"
  fs.writeFileSync(path.join(bin, "op"), '#!/bin/sh\nif [ "$1" = "read" ] && [ "$2" = "op://Dev/GitHub/token" ]; then printf "%s\\n" "' + VALUE + '"; exit 0; fi\necho "[ERROR] item isn\'t an item" >&2; exit 1\n'); fs.chmodSync(path.join(bin, "op"), 0o755);
  const agent = path.join(dir, "agentbin", "claude"); fs.mkdirSync(path.dirname(agent));
  fs.copyFileSync(path.join(ROOT, "test", "fixtures", "cred-agent.js"), agent); fs.chmodSync(agent, 0o755); fs.writeFileSync(path.join(path.dirname(agent), "cred-var"), "GH_TOKEN");
  const store = CRED.createCredentialStore({ file: path.join(lib, "credentials.json") });
  store.save({ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN", load: true });
  store.save({ name: "gone", manager: "1password", ref: "op://Dev/Missing/token", envVar: "GONE_TOKEN", load: true });
  const sock = "byxcred" + process.pid + "x" + Math.random().toString(36).slice(2, 7), tmpdir = tmux ? shortTmp("byxc-") : null;
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, BYX_CLAUDE_BIN: agent, BYX_IDLE_CLOSE_MIN: "0", ...(tmux ? { BYX_TMUX: "1", BYX_TMUX_SOCKET: sock, BYX_TMUX_BIN: TMUX, TMUX_TMPDIR: tmpdir } : { BYX_TMUX: "0" }) };
  delete env.INVOCATION_ID; delete env.BYX_PROFILE; delete env.TMUX; delete env.BYX_MAX_TERMINALS;
  const logs = [];
  const LOG = require("../src/lib/log.ts").createLogger({ out: { write: (s) => logs.push(s) }, err: { write: (s) => logs.push(s) }, env: {} });
  const log = LOG.scoped("terminals");
  const { createTerminals } = require("../server/terminals");
  const T = createTerminals({ dataDir: path.join(data, "terminals"), env, log, pollMs: 50, ...(tmux ? {} : { tmux: false }),
    credentials: () => CRED.resolveForChat(store.list(), ["gh", "gone"], { env, log }) });
  const tmuxEnv = { ...process.env, TMUX_TMPDIR: tmpdir || "" }; delete tmuxEnv.TMUX;
  t.after(() => {
    try { T.stop(); } catch { /* gone */ }
    if (tmux) { try { cp.execFileSync(TMUX, ["-L", sock, "kill-server"], { stdio: "ignore", env: tmuxEnv }); } catch { /* none */ } fs.rmSync(tmpdir, { recursive: true, force: true }); }
    fs.rmSync(dir, { recursive: true, force: true }); MASK._reset();
  });
  const tmuxOut = (args) => { try { return cp.execFileSync(TMUX, ["-L", sock, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: tmuxEnv }); } catch { return ""; } };
  return { VALUE, dir, data, lib, agent, T, logs, tmuxOut, go: () => fs.writeFileSync(path.join(path.dirname(agent), "cred-go"), ""), seen: () => { try { return fs.readFileSync(path.join(path.dirname(agent), "cred-seen"), "utf8"); } catch { return ""; } } };
}

async function checkChat(s, { tmux }) {
  const t = s.T.create({ cwd: s.dir, name: "c" });
  await until(() => s.seen(), 15000, "the agent to report what it got");
  assert.equal(s.seen(), sha(s.VALUE), "the chat's process has the value in GH_TOKEN");
  const term = s.T._T.get(t.id);
  // Under tmux Byx reads tmux's drawing of the pane, not the agent's own bytes: a redraw (the client attaching) that lands between the agent's two writes puts cursor
  // moves inside the value. So the agent prints only once the client has drawn and gone quiet.
  if (tmux) await until(() => term.buf && Date.now() - term.lastOutAt >= 500, 15000, "the tmux client to have drawn");
  s.go();
  await until(() => term.buf.includes("[credential gh]"), 10000, "the masked value in the stream");
  assert.ok(!term.buf.includes(s.VALUE), "the terminal's stream and ring buffer never hold the value (it came in two chunks)");
  assert.ok(term.buf.includes("VALUE=[credential gh]"));
  const lines = s.T.screenLines(t.id) || []; assert.ok(!lines.join("\n").includes(s.VALUE), "nor the screen the chat view reads");
  // the failure note: the chat started anyway
  assert.deepEqual(s.T.info(term).credentialNotes, ["Credential gone was not loaded: the item was not found in 1Password."]);
  assert.ok(term.p, "the chat runs although one credential could not be read");
  // nothing on disk under the data folder or the library folder, nothing in the log
  assert.deepEqual(filesWith(s.data, s.VALUE), [], "no file under the data folder holds the value");
  assert.deepEqual(filesWith(s.lib, s.VALUE), [], "no file under the library folder holds the value");
  assert.ok(s.logs.length && !s.logs.join("").includes(s.VALUE), "the log never holds the value");
  if (tmux) {
    assert.ok(!s.tmuxOut(["show-environment", "-g"]).includes(s.VALUE), "not in tmux's global environment");
    assert.ok(!s.tmuxOut(["show-environment", "-t", "byx-" + t.id]).includes(s.VALUE), "not in the session's environment");
    assert.ok(!s.tmuxOut(["show-environment", "-g"]).includes("GH_TOKEN"), "not even the name");
    assert.deepEqual(fs.readdirSync(path.join(s.data, "terminals")).filter((f) => /\.launch\.|\.cred\./.test(f)), [], "the launch file and the hand-over socket are gone");
  }
  // what Byx sends and shows: Sync, a socket message, the chat's items, a notification
  const SR = require("../server/sync-redact");
  const line = SR.cleanLine(JSON.stringify({ type: "user", message: { role: "user", content: "here: " + s.VALUE } }));
  assert.ok(!line.line.includes(s.VALUE) && line.line.includes("[credential gh]")); assert.equal(line.hits.credential, 1);
  assert.ok(SR.recheckLine(JSON.stringify({ type: "x", text: s.VALUE })).line.includes("[credential gh]"), "the Server's own check masks it too");
  const { wire } = require("../src/lib/wire.ts");
  const msg = wire({ type: "v2_term_items", items: [{ type: "message", blocks: [{ type: "text", text: "got " + s.VALUE }] }] });
  assert.ok(!msg.includes(s.VALUE) && msg.includes("[credential gh]"), "a socket message to the page");
  const tr = path.join(s.dir, "transcript.jsonl");
  fs.writeFileSync(tr, JSON.stringify({ type: "user", uuid: "u1", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "token is " + s.VALUE } }) + "\n"
    + JSON.stringify({ type: "assistant", uuid: "u2", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: [{ type: "text", text: "I saw " + s.VALUE }] } }) + "\n");
  const TT = require("../src/terminals/bridge/transcript-tail.ts");
  const got = TT.readTail({ agent: require("../src/terminals/agents/claude.ts").CLAUDE, norm: null, trFile: null, trOff: 0, partialRead: false, title: null, titleAt: 0, titleKey: "" }, tr);
  const items = JSON.stringify(got.changed);
  assert.ok(got.changed.length >= 2 && !items.includes(s.VALUE) && items.includes("[credential gh]"), "the chat's transcript items");
  const sent = []; const { createPush } = require("../v2/push");
  const push = createPush({ dataDir: s.data, local: true, sender: async (_sub, payload) => { sent.push(payload); }, getPrefs: () => ({ needsYou: true, system: true }) });
  await push.notify({ kind: "needs_you", title: "Asks about " + s.VALUE, body: "value " + s.VALUE });
  assert.equal(sent.length, 1); assert.ok(!sent[0].includes(s.VALUE) && sent[0].includes("[credential gh]"), "a notification");
  assert.deepEqual(filesWith(s.data, s.VALUE), [], "still nothing on disk under the data folder");
}

// A cursor move in the middle of the value (what a redraw does), and no wait for the client to go quiet. The screen is what is waited for: a redraw that lands between
// the two writes can put the halves far apart in the stream.
async function checkRedraw(s) {
  fs.writeFileSync(path.join(path.dirname(s.agent), "cred-redraw"), "1");
  const t = s.T.create({ cwd: s.dir, name: "c" });
  await until(() => s.seen(), 15000, "the agent to report what it got");
  const term = s.T._T.get(t.id), screen = () => (s.T.screenLines(t.id) || []).join("\n");
  s.go();
  await until(() => screen().includes("[credential gh]"), 10000, "the masked value on the screen");
  assert.ok(!screen().includes(s.VALUE), "the screen never holds the value");
  assert.ok(!term.buf.includes(s.VALUE), "nor the stream and ring buffer");
}

test("credentials, tmux: a cursor move inside the value is still masked", { skip: !tmuxOk && "needs Linux or macOS with tmux 3.2 or newer", timeout: 60000 }, async (t) => {
  await checkRedraw(setup(t, { tmux: true }));
});

test("credentials, node-pty directly: a cursor move inside the value is still masked", { skip: !POSIX && "the stand-in op is a shell script", timeout: 60000 }, async (t) => {
  await checkRedraw(setup(t, { tmux: false }));
});

test("credentials, tmux: the value reaches only the chat's process; masked everywhere Byx shows or sends text; not in tmux's environment or on disk", { skip: !tmuxOk && "needs Linux or macOS with tmux 3.2 or newer", timeout: 60000 }, async (t) => {
  await checkChat(setup(t, { tmux: true }), { tmux: true });
});

test("credentials, node-pty directly: the same, the value merged into the spawn's environment only", { skip: !POSIX && "the stand-in op is a shell script", timeout: 60000 }, async (t) => {
  await checkChat(setup(t, { tmux: false }), { tmux: false });
});
