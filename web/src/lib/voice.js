// Voice input, the page's side: record with MediaRecorder (ui/voiceButton.js), turn the recording into a 16 kHz mono 16-bit WAV here in the browser,
// and send those bytes to POST /api/v2/voice/transcribe (v2/voice.js), which answers { ok, text }. The text goes in at the cursor; nothing is sent by itself.
//   encodeWav(samples, rate)   Float32 samples (-1..1) -> a PCM WAV ArrayBuffer, mono, 16-bit
//   downsample(samples, from, to)   averaging down (linear up), so 48 kHz becomes 16 kHz
//   toWav16k(blob)             decode the recording (OfflineAudioContext at 16 kHz when there is one, else AudioContext) and encode it
//   elapsed(ms)                "0:07"          pickMime(isSupported)   the first recording type this browser takes ("" = its own default)
//   transcribe(wav, net)       the upload, as lib/fileAttach.js uploadFile does it (X-Byx, the CSRF token, asked again once on a 403)
//   voiceStatus(net, fresh)    GET /api/v2/voice, kept for 30 s           statusLine(st)   Settings' one-line status
//   decode16k(blob)            the recording so far as 16 kHz mono samples (the live words decode the growing recording each tick)
//   quietCut(samples, from, to)   the quietest 200 ms between two sample offsets: where a long stretch of speech is cut for its full pass
//   liveText(field)            the words shown in a text box while speaking, kept apart from what the person typed (show, finish, drop)
//   audioCtx() / pcmTap(ctx, stream, onPcm)   the microphone as 16 kHz 16-bit pieces for the live words (v2/voice-live.js); the context is made in the tap (iOS)
//   livePush(net, id, pcm, from) / liveEnd(net, id)   POST /api/v2/voice/live          tidy(t)   sherpa's capitals-only words as a sentence
import { localNet } from "./net.js";

export const RATE = 16000, MAX_SECONDS = 120, MIN_SECONDS = 0.3;
export const WORDS = Object.freeze({
  notSetUp: "Voice input is not set up. Open Settings, Voice input.",
  blocked: "Microphone access was blocked. Allow it in your browser's site settings.",
  insecure: "Voice input needs a secure (https) page.",
  noRecorder: "This browser can't record audio.",
  noMic: "No microphone was found.",
  micFailed: "Could not start the microphone.",
  tooShort: "The recording was too short.",
  unreadable: "Could not read the recording.",
  nothing: "No speech was heard.",
  offline: "Could not reach the server. Check the connection and try again.",
  tooLong: "That recording is too long. Keep it under 2 minutes.",
  failed: "Transcription failed.",
});
/** Settings, Voice input: the status in one line, from GET /api/v2/voice (null: it could not be read). @param {any} st */
export function statusLine(st) {
  if (!st) return "Could not read the voice input status.";
  if (st.setup === "downloading") return "Downloading the model, " + (st.pct || 0) + "%.";
  if (st.ready) return "Ready. The mic beside Send turns your speech into text.";
  if (!st.binary) return "whisper-cli is not installed on this machine.";
  return "The speech model is not downloaded yet.";
}
/** The Settings route of the Voice input section (lib/settingsNav.js). */
export const SETTINGS_HASH = "#/settings/voice";

/** "0:07", "1:05", "2:00". @param {number} ms */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

const MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
/** The first type MediaRecorder takes here (Opus in WebM on Chrome and Firefox, MP4 on iOS Safari), or "" to let the browser pick. @param {(t: string) => boolean} [isSupported] */
export function pickMime(isSupported) {
  if (typeof isSupported !== "function") return "";
  for (const t of MIMES) { try { if (isSupported(t)) return t; } catch { /* try the next */ } }
  return "";
}

/** Samples at another rate: the mean of each output step's input when going down, linear when going up. @param {Float32Array} input @param {number} from @param {number} to */
export function downsample(input, from, to = RATE) {
  if (!input || !input.length || !(from > 0) || !(to > 0)) return new Float32Array(0);
  if (from === to) return Float32Array.from(input);
  const n = Math.max(1, Math.round((input.length * to) / from)), out = new Float32Array(n), step = from / to;
  if (to > from) {
    for (let i = 0; i < n; i++) { const x = i * step, a = Math.floor(x), b = Math.min(a + 1, input.length - 1), f = x - a; out[i] = input[Math.min(a, input.length - 1)] * (1 - f) + input[b] * f; }
    return out;
  }
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step), b = Math.min(input.length, Math.max(a + 1, Math.floor((i + 1) * step)));
    let sum = 0; for (let j = a; j < b; j++) sum += input[j];
    out[i] = b > a ? sum / (b - a) : 0;
  }
  return out;
}

/** A PCM WAV of these samples: RIFF/WAVE, fmt (PCM, 1 channel, rate, 16-bit), data. @param {Float32Array} samples @param {number} [rate] @returns {ArrayBuffer} */
export function encodeWav(samples, rate = RATE) {
  const n = samples ? samples.length : 0, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, samples[i] || 0)); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return buf;
}

/** One channel: the mean of an AudioBuffer's channels. @param {any} ab */
export function mixDown(ab) {
  const ch = ab.numberOfChannels || 1;
  if (ch === 1) return ab.getChannelData(0);
  const out = new Float32Array(ab.length);
  for (let c = 0; c < ch; c++) { const d = ab.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += d[i] / ch; }
  return out;
}

// decodeAudioData: a promise in today's browsers, callbacks in older Safari
const decode = (ctx, data) => new Promise((resolve, reject) => { const p = ctx.decodeAudioData(data, resolve, reject); if (p && typeof p.then === "function") p.then(resolve, reject); });

/** The recording as 16 kHz mono samples. Rejects when the browser can't decode it. @param {Blob} blob @returns {Promise<Float32Array>} */
export async function decode16k(blob) {
  const data = await blob.arrayBuffer(), g = /** @type {any} */ (globalThis);
  const Offline = g.OfflineAudioContext || g.webkitOfflineAudioContext;
  let ab = null;
  if (Offline) { try { ab = await decode(new Offline(1, 1, RATE), data.slice(0)); } catch { ab = null; } }      // decoded straight to 16 kHz
  if (!ab) {
    const Ctx = g.AudioContext || g.webkitAudioContext;
    if (!Ctx) throw new Error("no audio decoder");
    const ctx = new Ctx();
    try { ab = await decode(ctx, data.slice(0)); } finally { try { ctx.close(); } catch { /* closed */ } }
  }
  const mono = mixDown(ab);
  return ab.sampleRate === RATE ? mono : downsample(mono, ab.sampleRate, RATE);
}
/** The recording as a 16 kHz mono WAV. Rejects when the browser can't decode it. @param {Blob} blob @returns {Promise<{ wav: ArrayBuffer, seconds: number }>} */
export async function toWav16k(blob) {
  const samples = await decode16k(blob);
  return { wav: encodeWav(samples, RATE), seconds: samples.length / RATE };
}

/** The start of the quietest 200 ms window in samples[from..to) (RMS, 50 ms steps): a pause between words, where cutting loses nothing. @param {Float32Array} samples @param {number} from @param {number} to */
export function quietCut(samples, from, to) {
  const win = RATE / 5, step = RATE / 20, end = Math.min(to, samples.length) - win;
  let best = Math.min(to, samples.length), low = Infinity;
  for (let a = Math.max(0, from); a <= end; a += step) {
    let s = 0; for (let i = a; i < a + win; i++) s += samples[i] * samples[i];
    if (s < low) { low = s; best = a + win / 2; }
  }
  return Math.floor(best);
}

/**
 * The words shown live in a text box while speaking. The box keeps what was before and after the cursor when recording started; show(t) puts t
 * between them. Once the person edits the box, it stops touching it (alive() is false) and the words go in the usual way at the end.
 * finish(t) puts the final words there and says whether it could; drop() takes the live words out again (Cancel).
 * @param {any} field a textarea or input, or null
 */
export function liveText(field) {
  if (!field || typeof field.value !== "string") return { alive: () => false, show() {}, finish: () => false, drop() {} };
  const v = field.value, s = field.selectionStart == null ? v.length : field.selectionStart, e = field.selectionEnd == null ? s : field.selectionEnd;
  const before = v.slice(0, s), after = v.slice(e);
  let shown = null, ok = true;      // null: nothing shown yet, so the selection is still there
  const intact = () => ok && field.value === (shown === null ? v : before + shown + after);
  function put(t) {
    const x = spaced(before, t);
    field.value = before + x + after; shown = x;
    try { field.selectionStart = field.selectionEnd = before.length + x.length; } catch { /* no cursor */ }
    try { field.dispatchEvent(new Event("input", { bubbles: true })); } catch { /* no Event */ }
  }
  return {
    alive: () => (ok = intact()),
    show(t) { if (!(ok = intact()) || !t) return; put(t); },
    finish(t) { if (!(ok = intact())) return false; if (t) put(t); else if (shown !== null) put(""); if (typeof field.focus === "function") field.focus(); return true; },
    drop() { if (shown !== null && intact()) put(""); shown = null; },
  };
}

/** Upload the WAV and get its text: { ok: true, text } or { ok: false, error } in plain words, never rejects. @param {ArrayBuffer} wav @param {import("./net.js").Net} [net] */
export async function transcribe(wav, net = localNet, { partial = false, prompt = "" } = {}) {
  const { upload, getCsrf, refreshCsrf } = net;
  const q = [partial ? "partial=1" : "", prompt ? "prompt=" + encodeURIComponent(String(prompt).slice(-200)) : ""].filter(Boolean).join("&");      // prompt: the words just before this audio
  const once = () => upload("/api/v2/voice/transcribe" + (q ? "?" + q : ""), wav, { headers: { "content-type": "application/octet-stream", "x-byx": "1", "x-csrf-token": getCsrf() } }).done;
  try {
    if (!getCsrf()) await refreshCsrf();
    let r = await once();
    if (r.status === 403) { await refreshCsrf(); r = await once(); }      // the token changes with every unlock: ask again once
    const j = r.json || null;
    if (r.status === 200 && j && j.ok) return { ok: true, text: String(j.text || "") };
    if (r.status === 0) return { ok: false, error: WORDS.offline };
    if (r.status === 429) return { ok: false, busy: true, error: (j && j.error) || WORDS.failed };
    if (r.status === 503 || (j && j.code === "not_ready")) { statusCache.delete(net); return { ok: false, error: WORDS.notSetUp }; }
    if (r.status === 413) return { ok: false, error: WORDS.tooLong };
    return { ok: false, error: (j && j.error) || WORDS.failed };
  } catch { return { ok: false, error: WORDS.offline }; }
}

/** An AudioContext at 16 kHz when the browser allows it (else its own rate), made straight from the tap so iOS lets it run; null when there is none. */
export function audioCtx() {
  const g = /** @type {any} */ (globalThis), Ctx = g.AudioContext || g.webkitAudioContext;
  if (!Ctx) return null;
  try { return new Ctx({ sampleRate: RATE }); } catch { try { return new Ctx(); } catch { return null; } }
}
/** Float samples to 16-bit little-endian bytes. @param {Float32Array} s */
export function toPcm16(s) {
  const b = new ArrayBuffer(s.length * 2), v = new DataView(b);
  for (let i = 0; i < s.length; i++) { const x = Math.max(-1, Math.min(1, s[i] || 0)); v.setInt16(i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
  return new Uint8Array(b);
}
/**
 * The microphone as 16 kHz 16-bit pieces (about every 128 ms at 16 kHz) through a ScriptProcessor (an AudioWorklet module would need a script URL the
 * page's CSP does not allow). Returns { stop() } or null when it can't be set up. @param {any} ctx @param {MediaStream} stream @param {(b: Uint8Array) => void} onPcm
 */
export function pcmTap(ctx, stream, onPcm) {
  if (!ctx || typeof ctx.createScriptProcessor !== "function") return null;
  try {
    const src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(2048, 1, 1), rate = ctx.sampleRate;
    proc.onaudioprocess = (e) => { const d = e.inputBuffer.getChannelData(0); onPcm(toPcm16(rate === RATE ? d : downsample(d, rate, RATE))); };
    src.connect(proc); proc.connect(ctx.destination);      // the processor runs only while connected; it writes nothing, so nothing is heard
    if (ctx.state === "suspended" && typeof ctx.resume === "function") ctx.resume().catch(() => {});
    return { stop() { try { proc.onaudioprocess = null; src.disconnect(); proc.disconnect(); } catch { /* gone */ } try { ctx.close(); } catch { /* closed */ } } };
  } catch { try { ctx.close(); } catch { /* closed */ } return null; }
}
/** The next piece of recording id; the answer is the words heard from second from on: { ok, text } or { ok: false, code }. Never rejects. */
export async function livePush(net, id, pcm, from = 0, final = false) {
  const { upload, getCsrf, refreshCsrf } = net;
  try {
    if (!getCsrf()) await refreshCsrf();
    const r = await upload("/api/v2/voice/live?id=" + encodeURIComponent(id) + "&from=" + Math.max(0, from).toFixed(2) + (final ? "&final=1" : ""), pcm, { headers: { "content-type": "application/octet-stream", "x-byx": "1", "x-csrf-token": getCsrf() } }).done;
    const j = r.json || null;
    if (r.status === 200 && j && j.ok) return { ok: true, text: String(j.text || "") };
    if (r.status === 403) await refreshCsrf();
    return { ok: false, code: (j && j.code) || (r.status === 404 ? "not_ready" : "failed") };
  } catch { return { ok: false, code: "offline" }; }
}
let warmedAt = 0;
/** Load the live words' model ahead of a recording (the mic was hovered or focused), at most once a minute. */
export async function liveWarm(net) { if (Date.now() - warmedAt < 60000) return; warmedAt = Date.now(); try { if (!net.getCsrf()) await net.refreshCsrf(); net.upload("/api/v2/voice/live?warm=1", new Uint8Array(0), { headers: { "content-type": "application/octet-stream", "x-byx": "1", "x-csrf-token": net.getCsrf() } }); } catch { /* best effort */ } }
/** The recording is over (best effort). */
export function liveEnd(net, id) { try { net.upload("/api/v2/voice/live?id=" + encodeURIComponent(id) + "&end=1", new Uint8Array(0), { headers: { "content-type": "application/octet-stream", "x-byx": "1", "x-csrf-token": net.getCsrf() } }); } catch { /* best effort */ } }
/** The live words as a sentence: a model that writes only capitals ("AND SO I") is lowered first; then a capital first letter, and I. @param {string} t */
export function tidy(t) {
  const raw = String(t || "");
  const s = (raw === raw.toUpperCase() ? raw.toLowerCase() : raw).replace(/\s+/g, " ").trim().replace(/\bi\b/g, "I").replace(/\bi'(m|ve|ll|d)\b/g, "I'$1");
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

const statusCache = new Map(), asking = new Map();      // net -> { at, value }; net -> the request in flight (many buttons ask at once)
/** GET /api/v2/voice (null when it can't be read), kept 30 s per net. @param {import("./net.js").Net} [net] @param {boolean} [fresh] */
export function voiceStatus(net = localNet, fresh = false) {
  const c = statusCache.get(net);
  if (!fresh && c && Date.now() - c.at < 30000) return Promise.resolve(c.value);
  if (!fresh && asking.has(net)) return asking.get(net);
  const p = Promise.resolve().then(() => net.getJson("/api/v2/voice")).catch(() => null).then((value) => { statusCache.set(net, { at: Date.now(), value }); asking.delete(net); return value; });
  asking.set(net, p);
  return p;
}
/** The status read last (or null), without asking. @param {import("./net.js").Net} [net] */
export const cachedStatus = (net = localNet) => { const c = statusCache.get(net); return c && Date.now() - c.at < 30000 ? c.value : null; };

/** The text to insert after the text before the cursor: a space first when it would run into a word. @param {string} before @param {string} text */
export const spaced = (before, text) => (text && before && !/\s$/.test(before) ? " " + text : text);

/** Put text into an input or textarea at its cursor (replacing a selection) and keep the focus there. @param {any} input @param {string} text */
export function insertAt(input, text) {
  const v = String(input.value || ""), s = input.selectionStart == null ? v.length : input.selectionStart, e = input.selectionEnd == null ? s : input.selectionEnd;
  const t = spaced(v.slice(0, s), text);
  input.value = v.slice(0, s) + t + v.slice(e);
  try { input.selectionStart = input.selectionEnd = s + t.length; } catch { /* not every input type has a cursor */ }
  try { input.dispatchEvent(new Event("input", { bubbles: true })); } catch { /* no Event here */ }
  if (typeof input.focus === "function") input.focus();
}
