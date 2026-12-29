"use strict";
// Voice input: speech to text on this machine with whisper.cpp's whisper-cli, one process per recording, nothing resident while idle.
//   createVoice({ dataDir, log, env, spawn, fetchImpl, platform }) -> { status(), setup(), transcribe(buf) }
//   status()       { ok: true, ready, binary, model, modelName, setup: "idle" | "downloading" | "failed", pct, error, how }
//                  how: one plain line on what to do when whisper-cli is missing ("" when it is there). Paths are shown (the owner's Settings page, behind the gate).
//   setup()        starts the model download (MODEL_URL, about 82 MB) to <model>.part, checks its size and sha256, then renames it. One at a time; progress in status().
//                  It never installs whisper-cli: that is the owner's step (status().how says how).
//   transcribe(buf)  buf: a 16 kHz mono 16-bit PCM WAV (the page makes it, web/src/lib/voice.js). Resolves { ok: true, text } or { ok: false, code, error }:
//                  code bad_audio (400), not_ready (503), busy (429), timeout / failed (500). One whisper-cli at a time, up to 3 more waiting; busy() says
//                  a new one would be refused (the route asks before reading the upload). whisper-cli gets a small environment (childEnv), not Byx's.
//   transcribe(buf, { prompt })  prompt: the words just before this audio (a later part of a long recording), given to whisper-cli as --prompt so the
//                  part reads on from them (capitals, punctuation, names). Cleaned and cut to 200 characters (promptOf).
//   transcribe(buf, { partial: true })  the live words while someone is still speaking: at most 30 s, never waits in the queue (busy at once when
//                  whisper-cli is already running, so the page just skips that tick). busy(true) says a partial would be refused.
// Where things are: the program is BYX_WHISPER_BIN, else <dataDir>/voice/bin/whisper-cli (.exe on Windows), else whisper-cli on PATH.
// The model is BYX_VOICE_MODEL (a file), else <dataDir>/voice/models/ggml-base.en-q8_0.bin. Each recording is written to <dataDir>/voice/tmp (owner only) and deleted after; the folder is emptied at start.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const childProcess = require("child_process");

const MODEL_NAME = "ggml-base.en-q8_0.bin";
const MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/" + MODEL_NAME;
const MODEL_SIZE = 81781811;                                                             // pinned: the file as published on 2026-12-18
const MODEL_SHA256 = "a4d4a0768075e13cfd7e19df3ae2dbc4a68d37d36a7dad45e8410c9a34f8c87e";
const MIN_SECONDS = 0.3, MAX_SECONDS = 120, PARTIAL_MAX_SECONDS = 30, TIMEOUT_MS = 90000, MAX_WAITING = 3, MAX_OUT = 65536, STALL_MS = 60000;

const bad = (error) => ({ ok: false, code: "bad_audio", error });

/**
 * Checks a WAV is what whisper-cli is given: RIFF/WAVE, PCM, 1 channel, 16000 Hz, 16 bits, a data chunk, 0.3 s to 120 s.
 * Returns { ok: true, seconds, dataOffset, dataBytes } or { ok: false, code: "bad_audio", error } in plain words.
 * @param {Buffer} buf
 */
function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return bad("The recording is not a WAV file.");
  let fmt = null, at = 12;
  while (at + 8 <= buf.length) {
    const id = buf.toString("ascii", at, at + 4), size = buf.readUInt32LE(at + 4), body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > buf.length) return bad("The recording is cut short.");
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === "data") {
      if (!fmt) return bad("The recording has no format chunk.");
      if (fmt.format !== 1) return bad("The recording must be plain PCM.");
      if (fmt.channels !== 1) return bad("The recording must be mono.");
      if (fmt.rate !== 16000) return bad("The recording must be 16 kHz.");
      if (fmt.bits !== 16) return bad("The recording must be 16-bit.");
      if (body + size > buf.length) return bad("The recording is cut short.");
      const seconds = size / (16000 * 2);
      if (seconds < MIN_SECONDS) return bad("The recording is too short.");
      if (seconds > MAX_SECONDS) return bad("The recording is over 2 minutes.");
      return { ok: true, seconds, dataOffset: body, dataBytes: size };
    }
    at = body + size + (size & 1);                                                     // chunks are padded to an even length
  }
  return bad(fmt ? "The recording has no sound data." : "The recording has no format chunk.");
}

/** whisper-cli's output as one line: trimmed, lines joined, and its markers ([BLANK_AUDIO], [ Silence ], a line that is only "(music)") left out. @param {string} s */
function cleanText(s) {
  return String(s || "").split(/\r?\n/)
    .map((l) => l.replace(/\[[^\]]*\]/g, " ").trim())
    .filter((l) => l && !/^\([^)]*\)$/.test(l) && !/^\*[^*]*\*$/.test(l))
    .join(" ").replace(/\s+/g, " ").trim();
}

/** Where whisper-cli is looked for, in order: BYX_WHISPER_BIN alone when it is set, else the data folder's copy, then each PATH folder. */
function binaryCandidates({ env = process.env, dataDir, platform = process.platform } = {}) {
  if (env.BYX_WHISPER_BIN) return [String(env.BYX_WHISPER_BIN)];
  const exe = "whisper-cli" + (platform === "win32" ? ".exe" : ""), out = [];
  if (dataDir) out.push(path.join(dataDir, "voice", "bin", exe));
  const PATH = env.PATH || env.Path || "";
  for (const dir of PATH.split(platform === "win32" ? ";" : ":")) if (dir) out.push(path.join(dir, exe));
  return out;
}

const isFile = (p, exec) => { try { if (!fs.statSync(p).isFile()) return false; if (exec) fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };

/** The environment whisper-cli runs with: only what it needs (PATH, the temp folder, home, locale, the library path of a shared build), never Byx's own secrets. */
function childEnv(env = process.env, platform = process.platform) {
  const keys = platform === "win32" ? ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "PATHEXT"] : ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH"];
  const out = {};
  for (const k of keys) if (env[k] !== undefined) out[k] = String(env[k]);
  return out;
}

/** A failure in words with no path in it (an fs error's message names the file): our own messages, a stall, or the error code. */
function downloadWhy(e, writeErr) {
  if (writeErr) return "the file could not be saved (" + (writeErr.code || "write error") + ")";
  if (e && e.own) return e.message;
  if (e && e.name === "AbortError") return "it stalled";
  if (e && typeof e.code === "string" && /^E[A-Z0-9_]+$/.test(e.code)) return "the file could not be saved (" + e.code + ")";
  return "a network error";
}
const own = (m) => Object.assign(new Error(m), { own: true });

function createVoice({ dataDir, log = () => {}, env = process.env, spawn = childProcess.spawn, fetchImpl = globalThis.fetch, platform = process.platform, setPriority = os.setPriority, timeoutMs = TIMEOUT_MS, killWaitMs = 5000, threads = Math.max(1, Math.min(4, (os.cpus() || []).length || 1)), createWriteStream = fs.createWriteStream }) {
  const voiceDir = path.join(dataDir, "voice"), tmpDir = path.join(voiceDir, "tmp");
  const defaultModel = path.join(voiceDir, "models", MODEL_NAME);
  const modelPath = () => (env.BYX_VOICE_MODEL ? String(env.BYX_VOICE_MODEL) : defaultModel);
  const binary = () => binaryCandidates({ env, dataDir, platform }).find((p) => isFile(p, platform !== "win32")) || "";
  const dl = { state: "idle", pct: 0, error: "" };
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* recordings left by a crash: best effort */ }

  // Build choice: how names the real folder (this is the owner's Settings page behind the gate, which shows paths elsewhere too, e.g. Accounts).
  function status() {
    const bin = binary(), model = isFile(modelPath(), false);
    const how = bin ? "" : "Install whisper.cpp's whisper-cli and put it at " + path.join(voiceDir, "bin", "whisper-cli" + (platform === "win32" ? ".exe" : "")) + ", or set BYX_WHISPER_BIN to its path. Byx downloads the model, not the program.";
    return { ok: true, ready: !!bin && model, binary: !!bin, model, modelName: path.basename(modelPath()), setup: dl.state, pct: dl.pct, error: dl.error, how };
  }

  // ---- the model download: <model>.part, hashed while it streams, checked, then renamed into place. Any failure (network, a stall, a full disk)
  // cancels the stream, deletes the .part file and leaves the state "failed" with a reason that names no path.
  async function download() {
    const dest = modelPath(), part = dest + ".part", ac = new AbortController();
    let out = null, reader = null, stall = null, writeErr = null;
    const kick = () => { clearTimeout(stall); stall = setTimeout(() => ac.abort(), STALL_MS); };
    // waits for a write stream event, or fails on its error or close
    const waitFor = (ev) => new Promise((resolve, reject) => {
      const off = () => { out.off(ev, ok); out.off("error", bad); out.off("close", closed); ac.signal.removeEventListener("abort", stalled); };
      const ok = () => { off(); resolve(); };
      const bad = (e) => { off(); reject(e); };
      const closed = () => { off(); reject(writeErr || own("the file closed early")); };
      const stalled = () => { off(); reject(writeErr || own("it stalled")); };      // a disk that stops taking writes: the stall timer ends the wait too
      if (ac.signal.aborted) return stalled();
      out.once(ev, ok); out.once("error", bad); out.once("close", closed); ac.signal.addEventListener("abort", stalled, { once: true });
    });
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      kick();
      const res = await fetchImpl(MODEL_URL, { redirect: "follow", signal: ac.signal });
      if (!res || !res.ok || !res.body) throw own("the download did not start (HTTP " + (res ? res.status : "no answer") + ")");
      const hash = crypto.createHash("sha256");
      out = createWriteStream(part);
      out.on("error", (e) => { writeErr = writeErr || e; ac.abort(); });
      let got = 0;
      reader = res.body.getReader();
      for (;;) {
        if (writeErr) throw writeErr;
        const { done, value } = await reader.read();
        kick();
        if (done) break;
        got += value.length;
        if (got > MODEL_SIZE) throw own("the download is bigger than expected");
        hash.update(value);
        if (!out.write(value)) await waitFor("drain");
        dl.pct = Math.min(99, Math.floor((got / MODEL_SIZE) * 100));
      }
      const finished = waitFor("finish"); out.end(); await finished;      // the stall timer still runs while the file is flushed
      clearTimeout(stall);
      if (writeErr) throw writeErr;
      out = null;
      if (got !== MODEL_SIZE) throw own("the download is the wrong size");
      if (hash.digest("hex") !== MODEL_SHA256) throw own("the download does not match the expected file");
      fs.renameSync(part, dest);
      dl.state = "idle"; dl.pct = 100; dl.error = "";
      log("voice: model downloaded to " + dest);
    } catch (e) {
      clearTimeout(stall);
      if (reader) { try { reader.cancel().catch(() => {}); } catch { /* cancelled */ } } else ac.abort();
      if (out) { try { out.destroy(); } catch { /* closing anyway */ } }
      try { fs.rmSync(part, { force: true }); } catch { /* nothing to remove */ }
      dl.state = "failed"; dl.pct = 0; dl.error = "The model download failed: " + downloadWhy(e, writeErr) + ". Try again.";
      log("voice: model download failed: " + ((writeErr && writeErr.message) || (e && e.message) || e));
    }
  }
  let dlRun = null;
  function setup() {
    if (env.BYX_VOICE_MODEL) { dl.state = "failed"; dl.error = "BYX_VOICE_MODEL is set, so Byx does not download a model over it."; return status(); }
    if (dl.state !== "downloading" && !isFile(modelPath(), false)) {
      dl.state = "downloading"; dl.pct = 0; dl.error = "";
      dlRun = download().finally(() => { dlRun = null; });
    }
    return status();
  }

  // ---- one whisper-cli at a time; up to MAX_WAITING more wait their turn
  let running = false;
  const queue = [];
  const next = () => { const go = queue.shift(); if (go) go(); else running = false; };
  const turn = () => {
    if (!running) { running = true; return Promise.resolve(true); }
    if (queue.length >= MAX_WAITING) return Promise.resolve(false);
    return new Promise((r) => queue.push(() => r(true)));
  };
  /** Would a new recording be refused as busy right now? The route asks before it reads the upload. */
  const busy = (partial = false) => running && (partial || queue.length >= MAX_WAITING);

  // Resolves once whisper-cli has exited (after a timeout too: killed, then waited for up to killWaitMs), so its file can go and the next one can start.
  function run(bin, model, file, prompt = "") {
    return new Promise((resolve) => {
      let child = null, out = "", errTail = "", done = false, timer = null, capT = null, timedOut = false;
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(capT); resolve(r); };
      const TIMED_OUT = { ok: false, code: "timeout", error: "Transcription took too long." };
      try {
        child = spawn(bin, ["-m", model, "-f", file, "-t", String(threads), "-nt", "-np", "-l", "en", ...(prompt ? ["--prompt", prompt] : [])], { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: childEnv(env, platform) });
      } catch (e) { log("voice: could not start whisper-cli: " + ((e && e.message) || e)); return finish({ ok: false, code: "failed", error: "Could not start whisper-cli." }); }
      timer = setTimeout(() => {
        timedOut = true; log("voice: whisper-cli timed out");
        try { child.kill("SIGKILL"); } catch { /* gone already */ }
        capT = setTimeout(() => finish(TIMED_OUT), killWaitMs);
      }, timeoutMs);
      try { if (child.pid) setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
      if (child.stdout) child.stdout.on("data", (d) => { if (out.length < MAX_OUT) out += String(d); });
      if (child.stderr) child.stderr.on("data", (d) => { errTail = (errTail + String(d)).slice(-400); });
      child.on("error", (e) => { log("voice: whisper-cli failed to start: " + ((e && e.message) || e)); finish({ ok: false, code: "failed", error: "Could not start whisper-cli." }); });
      child.on("close", (code) => {
        if (timedOut) return finish(TIMED_OUT);
        if (code !== 0) { log("voice: whisper-cli exited " + code + ": " + errTail.trim()); return finish({ ok: false, code: "failed", error: "Transcription failed." }); }
        finish({ ok: true, text: cleanText(out) });
      });
    });
  }

  /** opts.gone(): the request went away while it waited, so its turn is skipped. */
  async function transcribe(buf, { gone = () => false, partial = false, prompt = "" } = {}) {
    const w = parseWav(buf);
    if (!w.ok) return w;
    if (partial && w.seconds > PARTIAL_MAX_SECONDS) return bad("A live update is over 30 seconds.");
    const bin = binary(), model = modelPath();
    if (!bin || !isFile(model, false)) return { ok: false, code: "not_ready", error: "Voice input is not set up" };
    if (partial && running) return { ok: false, code: "busy", error: "Voice input is busy." };      // a live update never waits: the next tick brings newer audio anyway
    if (!(await turn())) return { ok: false, code: "busy", error: "Voice input is busy. Try again in a moment." };
    if (gone()) { next(); return { ok: false, code: "gone", error: "The request was closed." }; }
    const file = path.join(tmpDir, crypto.randomBytes(8).toString("hex") + ".wav");
    try {
      fs.mkdirSync(tmpDir, { recursive: true });      // the data folder is owner-only already (server/secure-file.js)
      fs.writeFileSync(file, buf, { flag: "wx" });
      return await run(bin, model, file, promptOf(prompt));
    } catch (e) {
      log("voice: " + ((e && e.message) || e));
      return { ok: false, code: "failed", error: "Transcription failed." };
    } finally {
      try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
      next();
    }
  }

  return { status, setup, transcribe, busy, _downloading: () => dlRun };
}

/** The words said just before this audio (the live words' settled part), as whisper's --prompt: one plain line, the last 200 characters, no control characters. */
const promptOf = (s) => String(s || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(-200);

// The HTTP answer for each result code.
const httpStatusOf = (r) => (r.ok ? 200 : r.code === "bad_audio" ? 400 : r.code === "not_ready" ? 503 : r.code === "busy" ? 429 : 500);

// The HTTP routes (v2/index.js adds them to its table). Both uploads are raw bytes (application/octet-stream), with the same write check as a file upload.
//   POST /api/v2/voice/transcribe   a 16 kHz mono WAV (web/src/lib/voice.js), up to 4 MB (2 minutes is 3.84 MB); ?partial=1 while the person is still speaking
//   POST /api/v2/voice/live?id=<recording>&from=<seconds>   the next piece of 16 kHz mono 16-bit audio, at most 10 s; answered with the words heard from that
//        second on; &final=1 is the last piece (the answer is the whole text); &end=1 closes the recording; ?warm=1 loads the model
const VOICE_MAX = 4 * 1024 * 1024;
const PIECE_MAX = 16000 * 2 * 10;
function voiceRoutes({ voiceSvc, voiceLive = null }) {
  const RAW = { type: /^application\/octet-stream/i };
  const drain = (req) => { if (typeof req.resume === "function") req.resume(); };
  const tooLarge = (c) => { c.res.setHeader("Connection", "close"); return c.send(413, { ok: false, code: "too_large", error: "That recording is too long. Keep it under 2 minutes." }); };
  const broken = (c, error) => { c.res.setHeader("Connection", "close"); return c.send(400, { ok: false, code: "bad_audio", error }); };
  async function upload(c) {
    const { req, res, url } = c, partial = url.searchParams.get("partial") === "1";
    if (Number(req.headers["content-length"]) > VOICE_MAX) { drain(req); return tooLarge(c); }
    if (voiceSvc.busy && voiceSvc.busy(partial)) { drain(req); res.setHeader("Connection", "close"); return c.send(429, { ok: false, code: "busy", error: "Voice input is busy. Try again in a moment." }); }      // refused before the upload is read
    let gone = false;
    if (typeof res.on === "function") res.on("close", () => { if (!res.writableEnded) gone = true; });      // the page went away: its turn in the queue is skipped
    let buf;
    try { buf = await c.body(VOICE_MAX, "raw"); }
    catch (e) { return e && e.code === "too_large" ? tooLarge(c) : broken(c, "The recording did not arrive whole."); }
    const prompt = url.searchParams.get("prompt") || "";      // the words before this part, whisper's --prompt
    const r = await voiceSvc.transcribe(buf, { gone: () => gone, partial, prompt });
    return c.send(httpStatusOf(r), r);
  }
  async function live(c) {
    const { req, url } = c, q = url.searchParams, id = q.get("id") || "";
    if (!voiceLive) { drain(req); return c.send(404, { ok: false, error: "not found" }); }
    if (q.get("warm") === "1") { drain(req); return c.send(200, voiceLive.warm()); }
    if (q.get("end") === "1") { drain(req); return c.send(200, voiceLive.end(id)); }
    let buf;
    try { buf = await c.body(PIECE_MAX, "raw"); }
    catch { return broken(c, "The audio did not arrive whole."); }
    const r = await voiceLive.push(id, buf, Number(q.get("from")) || 0, q.get("final") === "1");
    return c.send(httpStatusOf(r), r);
  }
  return (table) => {
    table.get("/api/v2/voice", { readOnly: "same" }, (c) => c.send(200, { ...voiceSvc.status(), ...(voiceLive ? voiceLive.status() : { live: false }) }));
    table.post("/api/v2/voice/setup", (c) => c.send(200, voiceSvc.setup()));
    table.post("/api/v2/voice/transcribe", RAW, upload);
    table.post("/api/v2/voice/live", RAW, live);
  };
}

module.exports = { voiceRoutes, createVoice, parseWav, cleanText, promptOf, binaryCandidates, childEnv, httpStatusOf, MODEL_NAME, MODEL_URL, MODEL_SIZE, MODEL_SHA256, MAX_SECONDS };
