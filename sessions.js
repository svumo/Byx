"use strict";
// The chat session registry: every pi chat process pi-web runs (and every terminal-bridge record) lives here.
// It owns create/resume, the line-JSON rpc to each process, event handling and the broadcast of what happens, the per-chat account,
// the folder map, the bridge records, and closing. server.js only routes websocket messages to it.
//
//   const reg = createSessions({ spawnPi, bcast, dataDir, home, accounts, ... });
//   reg.create(cwd, name, file, init) -> { s } | { error }       a new chat, or (with file) a resumed one; the same live file returns the live chat
//   reg.send(s, m, reply) / reg.abort(s) / reg.userClose(s, reply) / reg.models(s, reply) / reg.setModel(s, m, reply)   what a person does in a chat
//   reg.rpc(s, cmd) / reg.write(s, cmd) / reg.kill(s)              what the server itself does (workflow runs, v2 notes)
//   reg.on("settled" | "exit", id, fn) -> unsubscribe              many subscribers per event; id "*" hears every session
//   reg.lease(s) -> release                                        a workflow run holds its chat: a person's send/close is refused with "busy" meanwhile
//   reg.list() / reg.snapshot(s) / reg.values() / reg.get(id)      what the browser is shown
//   reg.attachBridge(ws)                                           the /bridge socket of a pi started in a terminal
//
// The seam is `spawnPi({ cwd, file }) -> child process` speaking the pi rpc protocol (one JSON object per line on stdin and stdout).
// realSpawnPi() is the real one; test/fixtures/fake-pi.js is the stand-in the tests use.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { spawn, execFile } = require("child_process");
const { checkImages } = require("./images");
const { createSessionAccounts, parseSwitch } = require("./session-accounts");

function killTree(proc) {
  if (!proc || !proc.pid) return;
  if (process.platform === "win32") execFile("taskkill", ["/PID", String(proc.pid), "/T", "/F"], () => {});
  else proc.kill("SIGKILL");
}

// The real pi: node cli.js --mode rpc with the extension set. Fixed argv; user input only ever reaches `cwd` and JSON on stdin, never the command line.
function realSpawnPi({ cli, ext = [] }) {
  return ({ cwd, file }) => spawn(process.execPath, [cli, "--mode", "rpc", "--no-extensions", ...ext.flatMap((e) => ["-e", e]), ...(file ? ["--session", file] : [])], { cwd, windowsHide: true });
}

const piImages = (arr) => checkImages(arr).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));   // throws a coded error (images.js) when any image is not good
const TERM_ONLY = "Not available for terminal sessions - use the terminal";

function createSessions({
  spawnPi, bcast, dataDir, home, accounts, log = () => {},
  legacyFoldersFile = null,                                  // folders.json from before it lived in dataDir: copied across once
  defaultDataDir = null,                                     // the data folder pi-web uses with no PI_WEB_DATA; the copy happens only when dataDir is this one
  onCreate = (s, init) => init.text,                          // v2: save composer attachments, prepend what is attached
  beforeSend = (s, text) => text,                             // v2: an idle chat hears about attachment changes with the next message
  closeGraceMs = 5000, killGraceMs = 2000,                    // how long a closed chat's process gets to exit by itself (a person's close / the server's kill) before it is killed
  startDelayMs = 1500,                                        // how long a new process gets before its state and first prompt are asked for
  reapMs = 120000,                                            // a dropped bridge record is kept this long so a reconnect reuses its id
  schedule = (fn, ms) => setTimeout(fn, ms),                  // the clock for the reap (tests inject their own)
  now = Date.now,
  killProc = killTree,
}) {
  if (typeof spawnPi !== "function") throw new Error("createSessions needs spawnPi");
  const sessions = new Map();
  let nextId = 1;
  let globalCommands = null;                                  // commands are identical across chats (same extension set): the first fetch is published for a draft chat that has no process yet

  // ---- data: folders.json and session-accounts.json live in dataDir; an old copy next to server.js is moved across once
  const FF = path.join(dataDir, "folders.json");
  // One-time carry-over of the old folders.json (it used to sit next to server.js). Only when dataDir IS the default data folder: a scratch
  // PI_WEB_DATA (tests, a Quick change preview, a second copy) must never touch the checkout's real file. It is a COPY, so the old file stays
  // where deploy backups and a rollback to the old code expect it, and it never overwrites an existing data copy.
  const sameDir = (a, b) => path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
  const copyOnce = (from, to) => {
    if (!from || !defaultDataDir || !sameDir(dataDir, defaultDataDir) || fs.existsSync(to) || !fs.existsSync(from)) return;
    try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); log("copied " + from + " to " + to + " (the old file is left in place)"); }
    catch (e) { log("could not copy " + from + ": " + e.message); }
  };
  copyOnce(legacyFoldersFile, FF);
  let folderMap = {}; try { const j = JSON.parse(fs.readFileSync(FF, "utf8")); if (j && typeof j === "object" && !Array.isArray(j)) folderMap = j; } catch {}
  const saveFolders = () => { try { fs.mkdirSync(path.dirname(FF), { recursive: true }); fs.writeFileSync(FF, JSON.stringify(folderMap)); } catch (e) { log("folders: could not save: " + e.message); } };
  const setFolder = (file, folder) => { if (!file || !folder) return false; folderMap[file] = String(folder); saveFolders(); return true; };
  const ACCFILE = path.join(dataDir, "session-accounts.json");
  const SESS_ACC = createSessionAccounts({ file: ACCFILE, log });

  // The active Claude/GLM account (what /acc wrote), shown on the chat's account switcher when the chat has no account of its own.
  let accCache = { at: 0, v: "" };
  const rawAcc = () => {
    if (now() - accCache.at > 1500) {
      let v = ""; try { v = String(JSON.parse(fs.readFileSync(path.join(home, ".pi/agent/account.json"), "utf8")).account || "").replace(/[^\w.-]/g, "").slice(0, 20); } catch {}
      accCache = { at: now(), v };
    }
    return accCache.v;
  };

  // ---- what the browser is shown
  const info = (s) => ({ id: s.id, acc: s.account || rawAcc(), accKnown: !!s.account, name: s.name, cwd: s.cwd, running: s.running, alive: s.alive, model: s.model, thinking: s.thinking, term: !!s.term, mode: s.mode || "agent", file: s.file || null, folder: (s.file && folderMap[s.file]) || s.folder || null, pid: s.proc ? s.proc.pid : null, started: s.started || null, lastAt: s.lastAt || null });
  const list = () => ({ type: "sessions", sessions: [...sessions.values()].sort((a, b) => +a.id - +b.id).map(info), folders: folderMap });
  const snapshot = (s) => ({ type: "snapshot", id: s.id, messages: s.messages, streaming: s.streaming, commands: s.commands });

  // ---- subscribers: many per event, each gets an unsubscribe. id "*" means every session.
  const subs = { settled: new Map(), exit: new Map() };
  function on(ev, id, fn) {
    const m = subs[ev]; if (!m) throw new Error("unknown session event: " + ev);
    if (typeof fn !== "function") throw new Error("a subscriber must be a function");
    const key = String(id); let set = m.get(key); if (!set) { set = new Set(); m.set(key, set); }
    set.add(fn);
    return () => { set.delete(fn); if (!set.size && m.get(key) === set) m.delete(key); };
  }
  function emit(ev, s) {
    const m = subs[ev];
    for (const key of [s.id, "*"]) for (const fn of [...(m.get(key) || [])]) { try { fn(s); } catch (e) { log("session " + s.id + " " + ev + " subscriber failed: " + e.message); } }
  }

  // ---- rpc to a pi process
  function rpc(s, cmd) {
    return new Promise((resolve) => {
      if (!s.alive || s.term) return resolve({ success: false, error: "session not running" });
      const id = "r" + crypto.randomUUID();
      const t = setTimeout(() => { s.pending.delete(id); resolve({ success: false, error: "timeout" }); }, 15000);
      s.pending.set(id, (r) => { clearTimeout(t); resolve(r); });
      s.proc.stdin.write(JSON.stringify({ ...cmd, id }) + "\n");
    });
  }
  const termSend = (s, cmd) => {
    if (!s.ws || s.ws.readyState !== 1) return;
    if (cmd.type === "prompt") s.ws.send(JSON.stringify({ type: "prompt", message: cmd.message }));
    else if (cmd.type === "abort") s.ws.send(JSON.stringify({ type: "abort" }));
  };
  const write = (s, cmd) => { if (s.term) return termSend(s, cmd); if (s.alive) s.proc.stdin.write(JSON.stringify(cmd) + "\n"); };

  async function refresh(s) {
    const st = await rpc(s, { type: "get_state" });
    if (st.success && st.data) {
      const m = st.data.model;
      s.model = m ? (m.name || m.id || String(m)) : s.model;
      if (m && m.id) s.modelRef = { provider: m.provider, id: m.id };
      s.thinking = st.data.thinkingLevel ?? s.thinking;
      if (st.data.sessionFile && !s.file) { s.file = st.data.sessionFile; if (s.folder) setFolder(s.file, s.folder); SESS_ACC.fileKnown(s); }
    }
    const c = await rpc(s, { type: "get_commands" });
    if (c.success && c.data) {
      s.commands = c.data.commands || [];
      if (!globalCommands && s.commands.length) { globalCommands = s.commands; bcast({ type: "commands", id: "*", commands: s.commands }); }
    }
    bcast(list());
    bcast({ type: "commands", id: s.id, commands: s.commands });
  }

  // ---- create / resume
  async function runInit(s, init) {
    init.text = onCreate(s, init);
    if (init.name) await rpc(s, { type: "set_session_name", name: init.name });
    if (init.acc && !accounts.isKnown(String(init.acc))) {      // only accounts in the table (accounts.js); anything else would be typed into the chat as a /acc command
      log("new chat: ignoring unknown account " + JSON.stringify(String(init.acc).slice(0, 20)));
      bcast({ type: "notify", id: s.id, message: "Unknown account, the chat stays on the current one: " + String(init.acc).slice(0, 20), level: "error" });
    } else if (init.acc) {
      // New-chat account pill: switch via the /acc extension command before anything else runs.
      const r = await rpc(s, { type: "prompt", message: "/acc " + String(init.acc).slice(0, 20) });
      if (!r || r.success !== false) { SESS_ACC.set(s, init.acc); bcast(list()); }
    }
    if (init.provider && init.model) await rpc(s, { type: "set_model", provider: String(init.provider).slice(0, 60), modelId: String(init.model).slice(0, 60) });
    if (init.text || (init.images && init.images.length)) write(s, { type: "prompt", message: init.text || "See the attached image.", ...(init.images && init.images.length ? { images: init.images } : {}) });
  }

  function create(cwd, name, file, init) {
    if (file) { for (const x of sessions.values()) if (x.file === file && x.alive) return { s: x }; }
    const dir = cwd && String(cwd).trim() ? path.resolve(String(cwd)) : home || process.cwd();
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { error: "Folder does not exist: " + dir };
    let proc; try { proc = spawnPi({ cwd: dir, file: file || null }); } catch (e) { return { error: "Could not start pi: " + String((e && e.message) || e) }; }
    const id = String(nextId++);
    const s = {
      id, file: file || null, name: (name && String(name).slice(0, 40)) || path.basename(dir) || dir, cwd: dir, proc,
      messages: [], streaming: "", running: false, alive: true, pending: new Map(),
      commands: [], model: "", thinking: "", started: now(), lastAt: now(), leases: 0,
    };
    sessions.set(id, s);
    SESS_ACC.restore(s);                                    // a resumed chat keeps the account it was on
    if (init && init.folder) s.folder = init.folder;
    if (init && init.wf) s.wf = true;                       // started by a workflow, not by a person
    let buf = "";
    proc.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
        if (line) { try { onEvent(s, JSON.parse(line)); } catch (e) { console.error("bad record", e.message); } }
      }
    });
    proc.stderr.on("data", (d) => console.error(`[${id}]`, d.toString().trim()));
    if (proc.stdin) proc.stdin.on("error", () => {});       // a write to a process that just died must not crash the server
    const gone = (err) => {                                  // exit and a failed spawn end the chat the same way: subscribers are told either way
      if (s.exited) return; s.exited = true; clearTimeout(s.killTimer);
      s.alive = false; s.running = false;
      for (const f of [...s.pending.values()]) f({ success: false, error: "session exited" });   // nobody is left to answer: do not make callers wait out the 15 s timeout
      s.pending.clear();
      if (err) bcast({ type: "error", id, error: String(err.message) });
      bcast(list());
      emit("exit", s);
      subs.exit.delete(id); subs.settled.delete(id);
    };
    proc.on("exit", () => gone());
    proc.on("error", (e) => gone(e));
    bcast(list());
    const boot = setTimeout(async () => {
      try {
        await refresh(s); if (init) await runInit(s, init);
        if (file) { const r = await rpc(s, { type: "get_messages" }); if (r.success && r.data) { s.messages = (r.data.messages || []).filter((m) => ["user", "assistant", "toolResult"].includes(m.role)); bcast(snapshot(s)); } }
      } catch (e) { log("session " + id + " start failed: " + e.message); }
    }, startDelayMs);
    if (boot.unref) boot.unref();
    return { s };
  }

  // ---- events from the process
  function onEvent(s, e) {
    switch (e.type) {
      case "response":
        if (e.id && s.pending.has(e.id)) { const f = s.pending.get(e.id); s.pending.delete(e.id); f(e); }
        else if (!e.success) bcast({ type: "error", id: s.id, error: e.error });
        break;
      case "agent_start": s.running = true; bcast(list()); break;
      case "message_start": if (e.message?.role === "assistant") s.streaming = ""; break;
      case "message_update": {
        const a = e.assistantMessageEvent;
        if (a && a.type === "text_delta") { s.streaming += a.delta; bcast({ type: "delta", id: s.id, delta: a.delta }); }
        else if (a && a.type === "thinking_delta" && a.delta) bcast({ type: "think", id: s.id, delta: String(a.delta) });
        break;
      }
      case "message_end": s.streaming = ""; s.lastAt = now(); s.messages.push(e.message); bcast({ type: "msg", id: s.id, message: e.message }); break;
      case "tool_execution_start":
        bcast({ type: "tool_start", id: s.id, callId: e.toolCallId, name: e.toolName, args: e.args != null ? e.args : null });
        break;
      case "tool_execution_end": {
        const out = e.result && Array.isArray(e.result.content) ? e.result.content.map((b) => b && b.text ? b.text : "").join("\n") : "";
        bcast({ type: "tool", id: s.id, callId: e.toolCallId, name: e.toolName, isError: !!e.isError, durationMs: e.durationMs, output: String(out).slice(0, 30000) });
        break;
      }
      case "agent_settled": s.running = false; s.lastAt = now(); bcast(list()); emit("settled", s); break;
      case "extension_ui_request": {
        const dialog = ["select", "confirm", "input", "editor"].includes(e.method);
        if (dialog) {
          write(s, { type: "extension_ui_response", id: e.id, cancelled: true });   // nothing in the console can show a pi dialog, so cancel it at once instead of leaving the agent waiting
        } else if (e.method === "setStatus" && e.statusKey === "mode-toggle") {
          s.mode = /plan/i.test(String(e.statusText || "")) ? "plan" : "agent"; bcast(list());
        } else if (e.method === "notify") {
          bcast({ type: "notify", id: s.id, message: e.message, level: e.notifyType || "info" });
          if (/Account →/.test(e.message || "")) { accCache.at = 0; setTimeout(() => refresh(s), 500); }
        }
        break;
      }
    }
  }

  // ---- closing
  function stopProc(s, graceMs) {
    try { s.proc.stdin.end(); } catch {}
    clearTimeout(s.killTimer);
    s.killTimer = setTimeout(() => { if (!s.exited) killProc(s.proc); }, graceMs); if (s.killTimer.unref) s.killTimer.unref();   // never after it exited: the pid may belong to something else by then
  }
  // The server's own close (a workflow run ends its chat; always allowed).
  function kill(s) { stopProc(s, killGraceMs); s.alive = false; sessions.delete(s.id); bcast(list()); }
  // Every chat process killed at once (the panic switch, shutdown). Returns how many were alive.
  function stopAll() { let n = 0; for (const s of sessions.values()) { if (s.proc && s.alive) n++; killProc(s.proc); } return n; }

  // ---- a workflow run holds its chat while it runs
  const lease = (s) => { s.leases = (s.leases || 0) + 1; let done = false; return () => { if (!done) { done = true; s.leases = Math.max(0, (s.leases || 1) - 1); } }; };
  const busy = (s) => (s.wf && s.leases > 0 ? "busy: a workflow run is using this chat" : null);

  // ---- what a person does in a chat (each takes `reply`, which answers the one browser that asked)
  async function send(s, m, reply) {
    const b = busy(s); if (b) { reply({ type: "error", id: s.id, error: b }); return; }
    let images; try { images = piImages(m.images); } catch (e) { reply({ type: "error", id: s.id, error: e.message }); return; }   // a bad image is reported to the sender, not dropped
    const text = beforeSend(s, String(m.message || "").slice(0, 200000));      // unchanged unless an attach note is waiting for this idle chat
    if (!s.term && /^\/compact(\s|$)/.test(text)) {
      const arg = text.slice(8).trim();
      bcast({ type: "notify", id: s.id, message: "Compacting context…", level: "info" });
      const r = await rpc(s, { type: "compact", ...(arg ? { customInstructions: arg } : {}) });
      bcast({ type: "notify", id: s.id, message: r.success ? "Context compacted" : "Compact failed: " + (r.error || "unknown"), level: r.success ? "info" : "error" });
      return;
    }
    const sw = !s.term && !images.length ? parseSwitch(text) : "";
    if (sw && !accounts.isKnown(sw)) { bcast({ type: "notify", id: s.id, message: "Unknown account: " + sw + ". Use one of " + accounts.ids().join(", "), level: "error" }); return; }       // not remembered and not sent on to pi
    if (sw) { SESS_ACC.set(s, sw); bcast(list()); }       // remember the account for THIS chat; the /acc command itself still goes to pi below
    if (text || images.length) write(s, { type: "prompt", message: text || "See the attached image.", ...(images.length ? { images } : {}), ...(s.running && !text.startsWith("/") ? { streamingBehavior: "followUp" } : {}) });
  }
  const abort = (s) => write(s, { type: "abort" });
  function userClose(s, reply) {
    if (s.term) { reply({ type: "error", id: s.id, error: TERM_ONLY }); return false; }
    const b = busy(s); if (b) { reply({ type: "error", id: s.id, error: b }); return false; }
    stopProc(s, closeGraceMs); sessions.delete(s.id); bcast(list()); return true;
  }
  async function models(s, reply) {
    if (s.term) return reply({ type: "error", id: s.id, error: TERM_ONLY });
    const r = await rpc(s, { type: "get_available_models" });
    const all = (r.data && r.data.models) || [];
    const onGlm = ((s.modelRef && s.modelRef.provider) || "") === "zai";
    reply({ type: "models", id: s.id, models: all.filter((m) => (m.provider === "zai") === onGlm) });
  }
  async function setModel(s, m, reply) {
    if (s.term) return reply({ type: "error", id: s.id, error: TERM_ONLY });
    const r = await rpc(s, { type: "set_model", provider: String(m.provider), modelId: String(m.modelId) });
    if (!r.success) reply({ type: "error", id: s.id, error: r.error });
    refresh(s);
  }

  // ---- bridge records: a pi started in a terminal connects to /bridge and shows up as a chat the console can watch and prompt
  // Name for a live session. The bridge sends basename(cwd) when pi has no session name, which made named chats flip to the folder name;
  // prefer the name saved in the session file.
  function liveName(sent, cwd, file) {
    const fallback = path.basename(cwd) || cwd;
    const n = String(sent || "").trim();
    if (n && n !== fallback) return n.slice(0, 60);
    if (file) {
      try {
        let name = "";
        for (const l of fs.readFileSync(file, "utf8").split("\n")) {
          if (!l.includes('"session_info"')) continue;
          try { const j = JSON.parse(l); if (j.name) name = j.name; } catch {}
        }
        if (name) return String(name).slice(0, 60);
      } catch {}
    }
    return (n || fallback).slice(0, 60);
  }
  function attachBridge(ws) {
    let s = null;
    ws.on("message", (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === "hello") {
        if (!s) s = (m.file && [...sessions.values()].find((x) => x.term && x.file === m.file)) || null;
        if (!s) { s = { id: String(nextId++), term: true, pending: new Map(), proc: null, leases: 0 }; sessions.set(s.id, s); }
        if (s.ws && s.ws !== ws) { try { s.ws.close(); } catch {} }
        const cwd = String(m.cwd || "");
        Object.assign(s, { ws, alive: true, file: m.file || null, cwd, name: liveName(m.name, cwd, m.file),
          model: m.model || "", thinking: m.thinking || "", running: !!m.running, messages: Array.isArray(m.messages) ? m.messages.slice(-200) : [],
          commands: Array.isArray(m.commands) ? m.commands : [], streaming: "" });
        bcast(list()); bcast(snapshot(s)); bcast({ type: "commands", id: s.id, commands: s.commands });
        return;
      }
      if (!s || s.ws !== ws) return;
      if (m.type === "msg" && m.message) { s.streaming = ""; s.messages.push(m.message); bcast({ type: "msg", id: s.id, message: m.message }); }
      else if (m.type === "delta") { s.streaming += String(m.delta || ""); bcast({ type: "delta", id: s.id, delta: m.delta }); }
      else if (m.type === "tool") bcast({ type: "tool", id: s.id, name: m.name, isError: !!m.isError });
      else if (m.type === "running") { s.running = !!m.running; bcast(list()); }
      else if (m.type === "state") { s.model = m.model || s.model; s.thinking = m.thinking || s.thinking; bcast(list()); }
    });
    ws.on("close", () => {
      if (!(s && s.ws === ws)) return;
      const mine = s; mine.alive = false; mine.running = false; bcast(list());
      // keep the id for a grace period so a reconnect reuses it instead of the UI jumping to another session
      schedule(() => { if (mine.ws === ws && !mine.alive) { sessions.delete(mine.id); bcast(list()); } }, reapMs);
    });
    ws.on("error", () => {});
  }

  return {
    create, send, abort, userClose, models, setModel, rpc, write, kill, stopAll, refresh, lease, busy, on,
    list, snapshot, info, get: (id) => sessions.get(String(id)), values: () => sessions.values(), size: () => sessions.size,
    folders: () => ({ ...folderMap }), setFolder, accountOf: (file) => SESS_ACC.get(file), liveName, attachBridge,
    _onEvent: onEvent, _accounts: SESS_ACC,
  };
}

module.exports = { createSessions, realSpawnPi, killTree, piImages };
