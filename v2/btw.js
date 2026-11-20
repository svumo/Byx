// /btw: a side question about a terminal chat's session, answered by a forked, tool-less headless Claude. It never touches the live terminal: nothing is typed
// into the pty, nothing is added to the main session or the chat, and it works while the main turn is running.
//
//   claude -p --resume <sid> --fork-session --tools "" --strict-mcp-config --no-session-persistence ...   (question on stdin)
//
// Verified by hand on Claude Code 2.1.329 (2026-11-19): it answers from the session so far, leaves the original transcript byte for byte unchanged, writes no
// new transcript file, and cannot run a tool. The question goes on stdin, never as an argument: `--tools` is variadic and would swallow it.
// Everything the model says is DATA for the page (plain text, never markup). Cost: each question re-reads the session, so it is reported per exchange.
"use strict";
const { spawn, execFile } = require("child_process");
const path = require("path");

const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_RE = /^[A-Za-z0-9][\w.:\-\[\]]{0,59}$/;                        // the same shape terminals.js accepts, and never a flag
const ID_RE = /^[\w-]{1,64}$/;
const LIMITS = { question: 4000, keep: 20, timeoutMs: 5 * 60 * 1000, reply: 200000 };

const oneLine = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
const fail = (code, message) => Object.assign(new Error(message), { code });

/** "/btw what is the plan?" -> { question }. Only a message that STARTS with /btw (then a space or the end) is a side question. */
function parseBtw(text) {
  if (typeof text !== "string") return null;
  const m = /^\s*\/btw(?:\s+([\s\S]*))?$/i.exec(text);
  return m ? { question: (m[1] || "").trim() } : null;
}

const WRAP = "This is a side question (/btw) about the conversation so far. Answer it briefly and directly, using only what is already in the session. "
  + "You have no tools and cannot change anything; do not continue, restart or re-plan the main task.\n\nQuestion:\n";

// On Windows claude is a node process with children: a plain kill leaves them running.
function killTree(proc, real) {
  try { if (real && process.platform === "win32" && proc.pid) execFile(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true }, () => {}); } catch { /* gone */ }
  try { proc.kill(); } catch { /* gone */ }
}

function claudeSide({ bin, env = process.env, spawnFn, timeoutMs = LIMITS.timeoutMs, maxOut = LIMITS.reply } = {}) {
  const real = !spawnFn, launch = spawnFn || spawn;
  return ({ sid, cwd, configDir, model, prompt, signal }) => new Promise((resolve, reject) => {
    if (!SID_RE.test(String(sid || ""))) return reject(fail("no_session", "this chat has no session to ask about yet"));
    if (model && !MODEL_RE.test(String(model))) return reject(fail("bad_request", "bad model name"));
    if (signal && signal.aborted) return reject(new Error("cancelled"));
    let exe; try { exe = bin || require("../terminals").findClaude(env); if (!exe) throw new Error("claude executable not found"); } catch (e) { return reject(e); }
    const args = ["-p", "--resume", sid, "--fork-session", "--output-format", "json", "--strict-mcp-config", "--disable-slash-commands", "--permission-mode", "dontAsk", "--no-session-persistence"];
    if (model) args.push("--model", String(model));
    args.push("--tools", "");
    const e = { ...env }; if (configDir) e.CLAUDE_CONFIG_DIR = configDir;
    let p; try { p = launch(exe, args, { cwd, env: e, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] }); } catch (x) { return reject(x); }
    let out = "", er = "", done = false, t = null;
    const onAbort = () => { killTree(p, real); fin(reject, new Error("cancelled")); };
    const fin = (f, v) => { if (done) return; done = true; clearTimeout(t); if (signal) signal.removeEventListener("abort", onAbort); f(v); };
    const why = () => oneLine(er || out, 300);
    t = setTimeout(() => { killTree(p, real); fin(reject, new Error("the side question took too long" + (why() ? ": " + why() : ""))); }, timeoutMs);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    p.stdout.on("data", (d) => { if (done) return; out += d; if (out.length > maxOut) { killTree(p, real); fin(reject, new Error("the side answer was too large")); } });
    p.stderr.on("data", (d) => { er += d; if (er.length > 20000) er = er.slice(-10000); });
    p.on("error", (x) => fin(reject, x));
    p.on("close", (code) => {
      if (done) return;
      let j = null; try { j = JSON.parse(out); } catch { /* not json */ }
      if (code !== 0) return fin(reject, new Error("claude exited " + code + (why() ? ": " + why() : "")));
      if (!j || typeof j !== "object") return fin(reject, new Error("claude sent an unexpected reply" + (why() ? ": " + why() : "")));
      if (j.is_error) return fin(reject, new Error(oneLine(j.result, 300) || "claude reported an error"));
      fin(resolve, { text: String(j.result == null ? "" : j.result), cost: typeof j.total_cost_usd === "number" ? j.total_cost_usd : 0 });
    });
    p.stdin.on("error", () => { /* it exited before reading the question: "close" says why */ });
    p.stdin.end(WRAP + String(prompt || ""));
  });
}

/** terminals: { get(id) -> { sid, cwd, account, model } | null }; configDirFor(account) -> a Claude config folder or null; run: claudeSide(...). */
function createBtw({ terminals, configDirFor, run, promote = null, now = Date.now, log = () => {} } = {}) {
  const hist = new Map(), live = new Map(), spentBy = new Map();             // spentBy: terminal id -> what its side questions cost since the server started (clearing the card does not reset it)                                   // terminal id -> exchanges (last 20) / the one running question's controller
  let n = 0;
  const copy = (x) => ({ ...x });
  const list = (id) => (hist.get(String(id)) || []).map(copy);
  const spent = (id) => spentBy.get(String(id)) || 0;

  async function ask(id, text) {
    id = String(id);
    const t = terminals && terminals.get(id); if (!t) throw fail("no_such_terminal", "no such terminal");
    const q = typeof text === "string" ? text.trim() : "";
    if (!q) throw fail("bad_request", "ask something after /btw"); if (q.length > LIMITS.question) throw fail("bad_request", "that question is too long");
    if (!SID_RE.test(String(t.sid || ""))) throw fail("no_session", "this chat has no session to ask about yet");
    if (live.has(id)) throw fail("busy", "a side question is already running here");
    let configDir; if (t.account) { configDir = configDirFor ? configDirFor(t.account) : null; if (!configDir) throw fail("bad_account", "side questions are not available on this account"); }
    const ctl = new AbortController(), ex = { id: now() + "-" + ++n, q, state: "working", at: now() };
    live.set(id, ctl);
    const arr = hist.get(id) || []; arr.push(ex); while (arr.length > LIMITS.keep) arr.shift(); hist.set(id, arr);
    try { const r = await run({ sid: t.sid, cwd: t.cwd, configDir, model: t.model || "", prompt: q, signal: ctl.signal }); ex.a = r.text; ex.cost = r.cost || 0; ex.state = "done"; if (ex.cost > 0) spentBy.set(id, spent(id) + ex.cost); }
    catch (e) { ex.state = "error"; ex.error = oneLine(e && e.message, 300) || "failed"; log("btw: failed (" + (e && e.code ? e.code : "run") + ")"); }
    finally { if (live.get(id) === ctl) live.delete(id); }
    return copy(ex);
  }
  /** A new chat in the same folder and account that starts from one answered exchange. It does not carry the old chat's history (build choice: a true fork would
   *  need a second process on the same session). `promote({ id, name, text })` is the terminal bridge's start-a-chat-from-a-terminal. */
  async function promoteExchange(id, exId) {
    id = String(id);
    if (!promote) throw fail("unavailable", "starting a chat from a side question is not available here");
    const x = (hist.get(id) || []).find((e) => e.id === exId);
    if (!x || x.state !== "done") throw fail("bad_request", "that side question has no answer to continue from");
    const text = "This started as a side question (/btw) in another chat in this folder. Use it as background and wait for my next message before doing anything.\n\nQuestion:\n" + x.q + "\n\nAnswer:\n" + x.a;
    return promote({ id, name: "Side: " + oneLine(x.q, 50), text });
  }
  function cancel(id) { const c = live.get(String(id)); if (!c) return false; c.abort(); return true; }
  function clear(id) { cancel(id); hist.delete(String(id)); }

  function handleWs(m, { reply }) {
    if (!m || typeof m.type !== "string" || !m.type.startsWith("v2_btw_")) return false;
    const rid = m.rid, id = m.id, err = (code, error) => reply({ type: "v2_btw_error", id: typeof id === "string" ? id.slice(0, 64) : "", rid, code, error });
    if (typeof id !== "string" || !ID_RE.test(id)) { err("bad_request", "bad terminal id"); return true; }
    if (m.type === "v2_btw_ask") { ask(id, m.text).then((exchange) => reply({ type: "v2_btw_done", id, rid, exchange, spent: spent(id) }), (e) => err(e.code || "failed", oneLine(e.message, 300))); return true; }
    if (m.type === "v2_btw_list") { reply({ type: "v2_btw_list", id, rid, exchanges: list(id), spent: spent(id) }); return true; }
    if (m.type === "v2_btw_cancel") { reply({ type: "v2_btw_ack", op: "cancel", id, rid, cancelled: cancel(id) }); return true; }
    if (m.type === "v2_btw_promote") { promoteExchange(id, typeof m.exchange === "string" ? m.exchange.slice(0, 80) : "").then((out) => reply({ type: "v2_btw_promoted", id, rid, terminal: out && out.terminal }), (e) => err(e.code || "failed", oneLine(e.message, 300))); return true; }
    if (m.type === "v2_btw_clear") { clear(id); reply({ type: "v2_btw_ack", op: "clear", id, rid }); return true; }
    return false;
  }
  const stop = () => { for (const c of live.values()) c.abort(); };                          // the server is shutting down: no side question outlives it
  return { ask, list, spent, promote: promoteExchange, cancel, clear, handleWs, stop };
}

module.exports = { parseBtw, claudeSide, createBtw, SID_RE, LIMITS };
