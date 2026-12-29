"use strict";
// The live words' helper process (v2/voice-live.js starts it with fork): sherpa-onnx's streaming recognizer, one stream per recording.
// It runs apart from Byx so a crash in the native library ends only this process. Messages (advanced serialization, so audio comes as a Buffer):
//   in:  { op: "open", id } | { op: "audio", id, seq, pcm: Buffer (16 kHz mono 16-bit), final? } | { op: "close", id }
//        final: the recording is over; 0.8 s of silence lets the last words through, then the stream is finished and closed.
//   out: { op: "ready" } once the model is loaded | { op: "text", id, seq, tokens, ts } after each piece of audio | { op: "error", error }
const MODEL = process.env.BYX_LIVE_MODEL_DIR;
let rec = null;
const streams = new Map();
const files = (d) => require("fs").readdirSync(d);
const pick = (all, re) => all.find((f) => re.test(f) && /int8\.onnx$/.test(f)) || all.find((f) => re.test(f) && /\.onnx$/.test(f));
try {
  const sherpa = require(process.env.BYX_SHERPA_MODULE || "sherpa-onnx-node"), path = require("path"), all = files(MODEL);
  rec = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { transducer: { encoder: path.join(MODEL, pick(all, /^encoder/)), decoder: path.join(MODEL, all.find((f) => /^decoder.*\.onnx$/.test(f) && !/int8/.test(f)) || pick(all, /^decoder/)), joiner: path.join(MODEL, pick(all, /^joiner/)) },
      tokens: path.join(MODEL, "tokens.txt"), numThreads: Math.max(1, Math.min(4, Number(process.env.BYX_LIVE_THREADS) || 2)), provider: "cpu", debug: 0 },
    decodingMethod: "greedy_search", enableEndpoint: false,
  });
  process.send({ op: "ready" });
} catch (e) { process.send({ op: "error", error: String((e && e.message) || e).slice(0, 300) }); process.exit(1); }

process.on("message", (m) => {
  if (!m || typeof m !== "object") return;
  if (m.op === "open") { if (!streams.has(m.id)) streams.set(m.id, rec.createStream()); return; }
  if (m.op === "close") { streams.delete(m.id); return; }
  if (m.op === "audio") {
    const s = streams.get(m.id); if (!s) return process.send({ op: "text", id: m.id, seq: m.seq, tokens: [], ts: [], gone: true });
    const b = Buffer.from(m.pcm), n = Math.floor(b.length / 2), f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = b.readInt16LE(i * 2) / 32768;
    if (n) s.acceptWaveform({ samples: f, sampleRate: 16000 });
    if (m.final) { s.acceptWaveform({ samples: new Float32Array(12800), sampleRate: 16000 }); s.inputFinished(); }
    while (rec.isReady(s)) rec.decode(s);
    const r = rec.getResult(s);
    if (m.final) streams.delete(m.id);
    process.send({ op: "text", id: m.id, seq: m.seq, tokens: r.tokens || [], ts: r.timestamps || [] });
  }
});
process.on("disconnect", () => process.exit(0));
