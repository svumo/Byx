"use strict";
// The live words while someone speaks: sherpa-onnx's streaming recognizer (k2-fsa) with NVIDIA's Nemotron 3.5 ASR streaming 0.6B (320 ms chunks,
// int8), in a helper process (v2/voice-live-worker.js). Words appear about half a second after they are said, with capitals and punctuation; it is
// more exact than whisper base, so when a whole recording went through it, its text is the final one (push with final). whisper (v2/voice.js)
// stays the fallback. Build choice: Nemotron over the earlier zipformer (wrong words at normal speed) and Kroko (licence unclear). ~35% of two cores while speaking.
//   createVoiceLive({ dataDir, log, env, fork, idleMs }) -> { status(), push(id, pcm, from), end(id) }
//   status()          { live: true } when sherpa-onnx-node and the model are here
//   push(id, pcm, from, final)  final: the recording is over (the last words come through and the stream closes). pcm: 16 kHz mono 16-bit audio, the next piece of recording id (a new id opens a stream). Resolves { ok: true, text }: the words
//                     heard from second from on (the part before is settled by whisper), or { ok: false, code, error }.
//   end(id)           the recording is over: its stream goes.          warm()   load the model now (the mic was hovered), for the idle time
// The helper starts on the first push (the model takes ~3 s to load; audio waits for it) and stops after idleMs with no recording, so nothing stays
// in memory while voice input is not used. At most MAX_STREAMS recordings at once; one unused for STREAM_IDLE_MS is closed.
// Where things are: the model folder is BYX_LIVE_MODEL_DIR, else <dataDir>/voice/models/<MODEL_DIR>; the module is sherpa-onnx-node (an optional
// dependency) or BYX_SHERPA_MODULE.
const fs = require("fs");
const os = require("os");
const path = require("path");
const childProcess = require("child_process");
const { childEnv } = require("./voice");

const MODEL_DIR = "sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-320ms-int8-2026-06-11";
const MAX_STREAMS = 4, STREAM_IDLE_MS = 30000, PUSH_TIMEOUT_MS = 15000, MAX_PCM = 16000 * 2 * 10;      // a piece is at most 10 s

/** The words from second from on: sherpa's pieces (" AND", " FE", "LL") after that time, joined. @param {string[]} tokens @param {number[]} ts @param {number} from */
function textFrom(tokens, ts, from = 0) {
  let s = "";
  for (let i = 0; i < tokens.length; i++) if (!(ts[i] < from)) s += tokens[i];
  return s.replace(/\s+/g, " ").replace(/\s+([.,!?;:])/g, "$1").trim();
}

function createVoiceLive({ dataDir, log = () => {}, env = process.env, fork = childProcess.fork, idleMs = 10 * 60000, setPriority = os.setPriority }) {
  const modelDir = () => (env.BYX_LIVE_MODEL_DIR ? String(env.BYX_LIVE_MODEL_DIR) : path.join(dataDir, "voice", "models", MODEL_DIR));
  const moduleOk = () => { if (env.BYX_SHERPA_MODULE) return true; try { require.resolve("sherpa-onnx-node"); return true; } catch { return false; } };
  const modelOk = () => { try { return fs.statSync(path.join(modelDir(), "tokens.txt")).isFile(); } catch { return false; } };
  let child = null, ready = null, idle = null, seq = 0;
  const waiting = new Map();      // seq -> resolve
  const streams = new Map();      // id -> last used
  function status() { return { live: moduleOk() && modelOk() }; }

  function stopChild(why) {
    clearTimeout(idle); idle = null;
    const c = child; child = null; ready = null; streams.clear();
    for (const [, done] of waiting) done({ ok: false, code: "failed", error: why || "The live words stopped." });
    waiting.clear();
    if (c) { try { c.kill(); } catch { /* gone */ } }
  }
  function start() {
    if (ready) return ready;
    const c = child = fork(path.join(__dirname, "voice-live-worker.js"), [], { serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"], execArgv: [],
      env: { ...childEnv(env), BYX_LIVE_MODEL_DIR: modelDir(), ...(env.BYX_SHERPA_MODULE ? { BYX_SHERPA_MODULE: String(env.BYX_SHERPA_MODULE) } : {}) } });
    try { if (c.pid) setPriority(c.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
    let errTail = "";
    if (c.stderr) c.stderr.on("data", (d) => { errTail = (errTail + String(d)).slice(-400); });
    ready = new Promise((resolve) => {
      c.on("message", (m) => {
        if (!m || typeof m !== "object") return;
        if (m.op === "ready") return resolve(true);
        if (m.op === "error") { log("voice-live: " + m.error); return resolve(false); }
        if (m.op === "text") { const done = waiting.get(m.seq); if (done) { waiting.delete(m.seq); done(m); } }
      });
      c.on("exit", (code) => { if (child === c) { log("voice-live: helper exited " + code + (errTail ? ": " + errTail.trim() : "")); stopChild(); } resolve(false); });
      c.on("error", (e) => { log("voice-live: " + ((e && e.message) || e)); resolve(false); });
    });
    return ready;
  }
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(() => { if (!streams.size) stopChild(); else touch(); }, idleMs);
    if (idle.unref) idle.unref();
  }
  function sweep() { const now = Date.now(); for (const [id, at] of streams) if (now - at > STREAM_IDLE_MS) { streams.delete(id); try { child && child.send({ op: "close", id }); } catch { /* gone */ } } }

  async function push(id, pcm, from = 0, final = false) {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) return { ok: false, code: "bad_audio", error: "Bad recording id." };
    if (!Buffer.isBuffer(pcm) || pcm.length > MAX_PCM || pcm.length % 2) return { ok: false, code: "bad_audio", error: "Bad audio piece." };
    if (!status().live) return { ok: false, code: "not_ready", error: "Live words are not set up." };
    sweep();
    if (!streams.has(id) && streams.size >= MAX_STREAMS) return { ok: false, code: "busy", error: "Voice input is busy." };
    if (!(await start()) || !child) return { ok: false, code: "failed", error: "The live words could not start." };
    touch();
    const c = child;
    if (!streams.has(id)) c.send({ op: "open", id });
    streams.set(id, Date.now());
    const n = ++seq;
    const m = await new Promise((resolve) => {
      const t = setTimeout(() => { waiting.delete(n); resolve({ ok: false, code: "timeout", error: "The live words took too long." }); }, PUSH_TIMEOUT_MS);
      waiting.set(n, (r) => { clearTimeout(t); resolve(r); });
      try { c.send({ op: "audio", id, seq: n, pcm, final: !!final }); } catch (e) { waiting.delete(n); clearTimeout(t); resolve({ ok: false, code: "failed", error: "The live words stopped." }); }
    });
    if (m.ok === false) return m;
    if (final) streams.delete(id);
    return { ok: true, text: textFrom(m.tokens || [], m.ts || [], Number(from) || 0) };
  }
  /** Loads the model ahead (the mic was hovered or focused), so the first words do not wait ~3 s. */
  function warm() { if (!status().live) return { ok: false }; start(); touch(); return { ok: true }; }
  function end(id) { if (streams.delete(id) && child) { try { child.send({ op: "close", id }); } catch { /* gone */ } } return { ok: true }; }

  return { status, push, end, warm, _stop: stopChild, _running: () => !!child };
}

module.exports = { createVoiceLive, textFrom, MODEL_DIR };
