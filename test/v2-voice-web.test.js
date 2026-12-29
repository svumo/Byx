// Voice input, the page's side (web/src/lib/voice.js and ui/voiceButton.js): the WAV it makes (header bytes, length, and that the server's parseWav takes it),
// the resampling, the time label, the recording type per browser, the Settings line, the space before inserted words; then the button in a small DOM with a fake
// microphone: not set up (one line, no recording), access blocked, no secure page, and a whole recording (red while on, tracks stopped, text inserted, never sent).
// Where the mic sits (beside Send in every composer) is checked in the sources. Real browsers and a real microphone were not driven here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const { parseWav } = require("../v2/voice");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const rd = (f) => fs.readFileSync(path.join(ROOT, "web", "src", f), "utf8");

test("encodeWav: a 44-byte PCM header (mono, 16 kHz, 16-bit) and 2 bytes a sample; the server's parseWav takes it", async () => {
  const V = await imp("lib/voice.js");
  const samples = new Float32Array(16000); samples[0] = 1; samples[1] = -1; samples[2] = 2;
  const buf = Buffer.from(V.encodeWav(samples, 16000));
  assert.equal(buf.length, 44 + 32000);
  assert.equal(buf.toString("ascii", 0, 4), "RIFF"); assert.equal(buf.readUInt32LE(4), 36 + 32000); assert.equal(buf.toString("ascii", 8, 16), "WAVEfmt ");
  assert.deepEqual([buf.readUInt32LE(16), buf.readUInt16LE(20), buf.readUInt16LE(22), buf.readUInt32LE(24), buf.readUInt32LE(28), buf.readUInt16LE(32), buf.readUInt16LE(34)], [16, 1, 1, 16000, 32000, 2, 16]);
  assert.equal(buf.toString("ascii", 36, 40), "data"); assert.equal(buf.readUInt32LE(40), 32000);
  assert.deepEqual([buf.readInt16LE(44), buf.readInt16LE(46), buf.readInt16LE(48)], [32767, -32768, 32767], "clipped to -1..1");
  const p = parseWav(buf); assert.equal(p.ok, true); assert.equal(p.seconds, 1);
  assert.equal(Buffer.from(V.encodeWav(new Float32Array(0))).length, 44);
});

test("downsample: 48 kHz and 44.1 kHz to 16 kHz keep the duration; the same rate is a copy; up is linear", async () => {
  const V = await imp("lib/voice.js");
  assert.equal(V.downsample(new Float32Array(48000), 48000, 16000).length, 16000);
  assert.equal(V.downsample(new Float32Array(44100 * 2), 44100, 16000).length, 32000);
  const flat = V.downsample(new Float32Array(480).fill(0.5), 48000, 16000); assert.ok(flat.every((x) => Math.abs(x - 0.5) < 1e-6), "averaging keeps a level");
  const same = new Float32Array([0.1, 0.2]); const copy = V.downsample(same, 16000, 16000); assert.deepEqual([...copy], [...same]); assert.notEqual(copy, same);
  assert.equal(V.downsample(new Float32Array(8000), 8000, 16000).length, 16000);
  assert.equal(V.downsample(new Float32Array(0), 48000, 16000).length, 0);
});

test("elapsed, pickMime, statusLine, spaced", async () => {
  const V = await imp("lib/voice.js");
  assert.deepEqual([0, 7400, 65000, 120000].map(V.elapsed), ["0:00", "0:07", "1:05", "2:00"]);
  assert.equal(V.pickMime((t) => t === "audio/webm;codecs=opus" || t === "audio/mp4"), "audio/webm;codecs=opus", "Chrome and Firefox: Opus in WebM");
  assert.equal(V.pickMime((t) => t === "audio/mp4"), "audio/mp4", "iOS Safari");
  assert.equal(V.pickMime((t) => t === "audio/ogg"), "audio/ogg");
  assert.equal(V.pickMime(() => false), ""); assert.equal(V.pickMime(undefined), "");
  assert.match(V.statusLine(null), /Could not read/);
  assert.match(V.statusLine({ ready: true }), /^Ready/);
  assert.equal(V.statusLine({ setup: "downloading", pct: 42 }), "Downloading the model, 42%.");
  assert.match(V.statusLine({ binary: false }), /whisper-cli is not installed/);
  assert.match(V.statusLine({ binary: true, model: false }), /not downloaded/);
  assert.deepEqual([V.spaced("", "hi"), V.spaced("say", "hi"), V.spaced("say ", "hi"), V.spaced("say\n", "hi")], ["hi", " hi", "hi", "hi"]);
  for (const w of Object.values(V.WORDS)) assert.doesNotMatch(w, /\u2014/, "no em dashes");
  assert.equal(V.WORDS.notSetUp, "Voice input is not set up. Open Settings, Voice input.");
});

/** A small DOM, a fake microphone and recorder, and a net that answers status and transcribe. */
function rig(t, { status = { ok: true, ready: true }, gum = null, secure = true, text = "hello there" } = {}) {
  const restore = dom.install();
  const P = Object.getPrototypeOf(document.createElement("div"));
  const had = "replaceChildren" in P; if (!had) P.replaceChildren = function (...k) { this.textContent = ""; this.append(...k); };
  const g = globalThis, saved = {}, keys = ["navigator", "MediaRecorder", "OfflineAudioContext", "isSecureContext"];
  for (const k of keys) saved[k] = Object.getOwnPropertyDescriptor(g, k);
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
  const stream = { getTracks: () => tracks };
  const set = (k, value) => Object.defineProperty(g, k, { value, configurable: true, writable: true });
  set("isSecureContext", secure);
  set("navigator", { mediaDevices: { getUserMedia: gum || (async () => stream) } });
  set("MediaRecorder", class {
    static isTypeSupported(t) { return t === "audio/webm;codecs=opus"; }
    constructor(s, o) { this.stream = s; this.mimeType = (o && o.mimeType) || ""; }
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; setImmediate(() => { if (this.ondataavailable) this.ondataavailable({ data: new Blob([new Uint8Array(100)], { type: this.mimeType }) }); if (this.onstop) this.onstop(); }); }
  });
  set("OfflineAudioContext", class { constructor(c, l, rate) { this.rate = rate; } decodeAudioData() { return Promise.resolve({ sampleRate: this.rate, numberOfChannels: 2, length: 16000, getChannelData: () => new Float32Array(16000).fill(0.25) }); } });
  const uploads = [], flashes = [], inserted = [];
  const net = { remote: false, getJson: async (p) => { assert.equal(p, "/api/v2/voice"); return status; }, getCsrf: () => "tok", refreshCsrf: async () => "tok",
    upload: (p, body, o) => { uploads.push({ p, body, o }); return { done: Promise.resolve({ status: 200, json: { ok: true, text } }), abort() {} }; } };
  t.after(() => { for (const k of keys) { if (saved[k]) Object.defineProperty(g, k, saved[k]); else delete g[k]; } if (!had) delete P.replaceChildren; restore(); });
  return { net, tracks, uploads, flashes, inserted };
}
const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setImmediate(r)); assert.ok(f(), "waited too long"); };

test("the mic: not set up says where to go and records nothing", async (t) => {
  const { createVoiceButton } = await imp("ui/voiceButton.js");
  const r = rig(t, { status: { ok: true, ready: false } });
  let started = 0; r.net.upload = () => { started++; return { done: Promise.resolve({ status: 0 }), abort() {} }; };
  const b = createVoiceButton({ insert: (x) => r.inserted.push(x), flash: (k, x) => r.flashes.push([k, x]), net: r.net });
  const mic = b.el.querySelector(".vmic");
  assert.equal(mic.getAttribute("aria-label"), "Voice input"); assert.equal(mic.getAttribute("aria-pressed"), "false");
  mic.click(); await until(() => r.flashes.length);
  assert.deepEqual(r.flashes, [["err", "Voice input is not set up. Open Settings, Voice input."]]); assert.equal(started, 0);
  assert.match(mic.title, /not set up/);
});

test("the mic: microphone access blocked, and a page that is not secure", async (t) => {
  const { createVoiceButton } = await imp("ui/voiceButton.js");
  const r = rig(t, { gum: async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); } });
  const b = createVoiceButton({ insert: () => {}, flash: (k, x) => r.flashes.push(x), net: r.net });
  b.el.querySelector(".vmic").click(); await until(() => r.flashes.length);
  assert.deepEqual(r.flashes, ["Microphone access was blocked. Allow it in your browser's site settings."]);
  Object.defineProperty(globalThis, "isSecureContext", { value: false, configurable: true, writable: true });
  b.el.querySelector(".vmic").click(); await until(() => r.flashes.length > 1);
  assert.equal(r.flashes[1], "Voice input needs a secure (https) page.");
});

test("the mic: tap records (red, time, Cancel), tap again stops, the WAV is uploaded like a file and the words are inserted, not sent", async (t) => {
  const { createVoiceButton } = await imp("ui/voiceButton.js");
  const r = rig(t);
  const b = createVoiceButton({ insert: (x) => r.inserted.push(x), flash: (k, x) => r.flashes.push(x), net: r.net });
  const mic = b.el.querySelector(".vmic"), time = b.el.querySelector(".vtime"), x = b.el.querySelector(".vx");
  mic.click(); await until(() => mic.getAttribute("aria-pressed") === "true");
  assert.ok(b.el.classList.contains("is-rec")); assert.equal(time.textContent, "0:00"); assert.equal(time.hasAttribute("hidden"), false); assert.equal(x.hasAttribute("hidden"), false);
  mic.click(); await until(() => r.inserted.length);
  assert.deepEqual(r.inserted, ["hello there"]); assert.deepEqual(r.flashes, []);
  assert.ok(r.tracks.every((tr) => tr.stopped), "the microphone is released");
  const u = r.uploads[0];
  assert.equal(u.p, "/api/v2/voice/transcribe");
  assert.deepEqual(u.o.headers, { "content-type": "application/octet-stream", "x-byx": "1", "x-csrf-token": "tok" });
  assert.equal(u.body.byteLength, 44 + 32000, "one second at 16 kHz, mixed down to mono");
  assert.equal(parseWav(Buffer.from(u.body)).ok, true);
  assert.equal(mic.getAttribute("aria-pressed"), "false"); assert.ok(!b.el.classList.contains("is-rec")); assert.equal(x.hasAttribute("hidden"), true);
  // Cancel: nothing is uploaded
  mic.click(); await until(() => mic.getAttribute("aria-pressed") === "true");
  x.click(); await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.uploads.length, 1); assert.ok(r.tracks.every((tr) => tr.stopped)); assert.equal(mic.getAttribute("aria-pressed"), "false");
});

test("the mic sits beside Send in the composer, the terminal's mini line and the workflow assistant; Settings has a Voice input section", () => {
  const c = rd("ui/composer.js");
  assert.match(c, /hint, voice\.el, send\)/, "composer: just before Send");
  assert.match(rd("ui/termRaw.js"), /miniIn, voice\.el,/);
 
  assert.match(rd("lib/settingsNav.js"), /sec: "voice", label: "Voice input"/);
  assert.match(rd("ui/settingsVoice.js"), /"Download model \(82 MB\)"/);
  const css = rd("composer.css");
  assert.match(css.slice(css.indexOf("@media (max-width: 899px)")), /\.vbtn \.vmic, \.vbtn \.vx \{ width: 44px; height: 44px; \}/, "44 px on a phone, like Send");
  assert.match(css, /\.vbtn \.vmic \{ width: 32px; height: 32px;/, "Send's size on a desktop");
});


test("insertAt: at the cursor, over a selection, with a space only when the words would run into a word; mixDown averages channels", async () => {
  const V = await imp("lib/voice.js");
  const field = (value, s, e = s) => ({ value, selectionStart: s, selectionEnd: e, focused: false, focus() { this.focused = true; }, dispatchEvent() {} });
  let f = field("say  now", 3); V.insertAt(f, "hello"); assert.equal(f.value, "say hello  now"); assert.equal(f.selectionStart, 9); assert.ok(f.focused);
  f = field("say X now", 4, 5); V.insertAt(f, "hello"); assert.equal(f.value, "say hello now", "a selection is replaced, after a space no space is added");
  f = field("", 0); V.insertAt(f, "hi"); assert.equal(f.value, "hi");
  f = field("line\n", 5); V.insertAt(f, "hi"); assert.equal(f.value, "line\nhi");
  const ab = { numberOfChannels: 2, length: 3, getChannelData: (c) => (c ? new Float32Array([1, 0, -1]) : new Float32Array([0, 0, 1])) };
  assert.deepEqual([...V.mixDown(ab)], [0.5, 0, 0]);
});

test("toWav16k: decoded at 16 kHz by OfflineAudioContext; when that fails, AudioContext at its own rate and resampled", async (t) => {
  const V = await imp("lib/voice.js"), g = globalThis, saved = { O: Object.getOwnPropertyDescriptor(g, "OfflineAudioContext"), A: Object.getOwnPropertyDescriptor(g, "AudioContext") };
  t.after(() => { for (const [k, d] of [["OfflineAudioContext", saved.O], ["AudioContext", saved.A]]) { if (d) Object.defineProperty(g, k, d); else delete g[k]; } });
  const set = (k, v) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  const buf = (rate, n, ch = 1) => ({ sampleRate: rate, numberOfChannels: ch, length: n, getChannelData: () => new Float32Array(n).fill(0.5) });
  set("OfflineAudioContext", class { constructor(c, l, rate) { this.rate = rate; } decodeAudioData() { return Promise.resolve(buf(this.rate, 8000, 2)); } });
  let w = await V.toWav16k(new Blob([new Uint8Array(10)]));
  assert.equal(w.seconds, 0.5); assert.equal(w.wav.byteLength, 44 + 16000); assert.equal(parseWav(Buffer.from(w.wav)).ok, true);
  let closed = 0;
  set("OfflineAudioContext", class { decodeAudioData(_d, _ok, bad) { bad(new Error("no")); } });      // the old callback form, failing
  set("AudioContext", class { decodeAudioData() { return Promise.resolve(buf(48000, 48000)); } close() { closed++; } });
  w = await V.toWav16k(new Blob([new Uint8Array(10)]));
  assert.equal(w.seconds, 1); assert.equal(w.wav.byteLength, 44 + 32000); assert.equal(closed, 1, "the fallback context is closed");
  delete g.OfflineAudioContext; delete g.AudioContext;
  await assert.rejects(V.toWav16k(new Blob([new Uint8Array(10)])));
});

test("the mic: the microphone is asked straight from the tap; cancel while the browser asks stops the tracks it gives later; a late not-set-up answer stops them too", async (t) => {
  const { createVoiceButton } = await imp("ui/voiceButton.js");
  let give = null, asked = 0;
  const r = rig(t, { gum: () => { asked++; return new Promise((res) => { give = res; }); } });
  let answer = null; r.net.getJson = () => new Promise((res) => { answer = res; });      // the status is not known yet at the tap
  const b = createVoiceButton({ insert: (x) => r.inserted.push(x), flash: (k, x) => r.flashes.push(x), net: r.net });
  b.el.querySelector(".vmic").click();
  assert.equal(asked, 1, "getUserMedia in the tap itself, before any network answer");
  b.cancel();
  give({ getTracks: () => r.tracks }); await new Promise((res) => setTimeout(res, 5));
  assert.ok(r.tracks.every((tr) => tr.stopped), "the late stream is stopped");
  assert.equal(b.el.querySelector(".vmic").getAttribute("aria-pressed"), "false");
  answer({ ok: true, ready: false });
  // second tap: the status is now known as not ready, so no microphone at all
  await new Promise((res) => setTimeout(res, 5));
  b.el.querySelector(".vmic").click(); await until(() => r.flashes.length);
  assert.equal(asked, 1); assert.deepEqual(r.flashes, ["Voice input is not set up. Open Settings, Voice input."]);
});

test("the mic: a not-set-up answer that comes after the microphone stops its tracks; cancel while transcribing inserts nothing", async (t) => {
  const { createVoiceButton } = await imp("ui/voiceButton.js");
  const r = rig(t);
  let answer = null; r.net.getJson = () => new Promise((res) => { answer = res; });
  const b = createVoiceButton({ insert: (x) => r.inserted.push(x), flash: (k, x) => r.flashes.push(x), net: r.net });
  b.el.querySelector(".vmic").click(); await new Promise((res) => setTimeout(res, 5));
  answer({ ok: true, ready: false }); await until(() => r.flashes.length);
  assert.ok(r.tracks.every((tr) => tr.stopped)); assert.equal(r.flashes[0], "Voice input is not set up. Open Settings, Voice input.");
  const r2 = rig(t); let done = null;
  r2.net.upload = () => ({ done: new Promise((res) => { done = res; }), abort() {} });
  const b2 = createVoiceButton({ insert: (x) => r2.inserted.push(x), flash: (k, x) => r2.flashes.push(x), net: r2.net });
  const mic = b2.el.querySelector(".vmic");
  mic.click(); await until(() => mic.getAttribute("aria-pressed") === "true");
  mic.click(); await until(() => !!done);
  b2.cancel();      // the chat changed while it was transcribing
  done({ status: 200, json: { ok: true, text: "for the other chat" } }); await new Promise((res) => setTimeout(res, 5));
  assert.deepEqual(r2.inserted, []); assert.ok(r2.tracks.every((tr) => tr.stopped));
});

test("every message box with a Send has the mic, and its host ends a recording when it leaves or changes chat", () => {
  assert.match(rd("ui/quickNew.js"), /mic\.el, beside, go/);
  const tv = rd("ui/termView.js");
  assert.match(tv, /composer\.stopVoice\(\);      \/\/ words spoken/, "a chat switch"); assert.match(tv, /hide\(\) \{ composer\.stopVoice\(\);/);
  assert.match(rd("ui/newChat.js"), /hide\(\) \{[^}]*composer\.stopVoice\(\)/);
  assert.match(rd("ui/termRaw.js"), /hide\(\) \{ voice\.cancel\(\);/);
  assert.match(rd("composer.css"), /@media \(pointer: coarse\) \{ \.vbtn \.vmic, \.vbtn \.vx \{ width: 44px; height: 44px;/);
});

test("quietCut: the quietest 200 ms in the range; liveText: live words between before and after the cursor, hands off once the box is edited", async () => {
  const V = await imp("lib/voice.js");
  const s = new Float32Array(16000 * 10).fill(0.5); s.fill(0, 16000 * 6, 16000 * 6 + 4000);
  const c = V.quietCut(s, 16000 * 2, 16000 * 9); assert.ok(c >= 16000 * 6 && c <= 16000 * 6 + 4000, "cut inside the pause: " + c);
  const box = (value, at) => ({ value, selectionStart: at, selectionEnd: at, events: 0, dispatchEvent() { this.events++; }, focus() {} });
  const f = box("Hi and bye", 2), l = V.liveText(f);
  l.show("there"); assert.equal(f.value, "Hi there and bye"); l.show("there you"); assert.equal(f.value, "Hi there you and bye"); assert.equal(f.selectionStart, 12);
  assert.equal(l.finish("there you go"), true); assert.equal(f.value, "Hi there you go and bye");
  const g = box("x", 1), m = V.liveText(g); m.show("one"); assert.equal(g.value, "x one"); m.drop(); assert.equal(g.value, "x");
  const e = box("", 0), n = V.liveText(e); n.show("a"); e.value = "typed"; n.show("a b"); assert.equal(e.value, "typed"); assert.equal(n.alive(), false); assert.equal(n.finish("a b c"), false);
  const k = box("", 0), o = V.liveText(k); k.value = "typed first"; o.show("a"); assert.equal(k.value, "typed first", "typing before the first word is kept too");
  assert.equal(V.liveText(null).finish("x"), false);
});

test("the mic: words show in the box while speaking (partial uploads), stop puts the final words there, Cancel takes them out", async (t) => {
  const { createVoiceButton } = await imp("ui/voiceButton.js");
  const r = rig(t);
  let rec = null; const Base = globalThis.MediaRecorder;
  Object.defineProperty(globalThis, "MediaRecorder", { value: class extends Base { constructor(...a) { super(...a); rec = this; } }, configurable: true, writable: true });
  let n = 0; r.net.upload = (p, body, o) => { r.uploads.push({ p, body, o }); n++; return { done: Promise.resolve({ status: 200, json: { ok: true, text: p.includes("partial=1") ? "hello" : "hello there" } }), abort() {} }; };
  const f = { value: "Say ", selectionStart: 4, selectionEnd: 4, dispatchEvent() {}, focus() {} };
  const b = createVoiceButton({ insert: (x) => r.inserted.push(x), flash: (k, x) => r.flashes.push(x), net: r.net, field: () => f });
  const mic = b.el.querySelector(".vmic");
  mic.click(); await until(() => mic.getAttribute("aria-pressed") === "true");
  rec.ondataavailable({ data: new Blob([new Uint8Array(100)], { type: rec.mimeType }) });
  await new Promise((res) => setTimeout(res, 1100)); await until(() => f.value === "Say hello");
  assert.equal(r.uploads[0].p, "/api/v2/voice/transcribe?partial=1");
  mic.click(); await until(() => f.value === "Say hello there");
  assert.deepEqual(r.inserted, [], "the final words replaced the live ones in the box"); assert.equal(r.uploads.at(-1).p, "/api/v2/voice/transcribe");
  f.value = "Say "; f.selectionStart = f.selectionEnd = 4;
  mic.click(); await until(() => mic.getAttribute("aria-pressed") === "true");
  rec.ondataavailable({ data: new Blob([new Uint8Array(100)], { type: rec.mimeType }) });
  await new Promise((res) => setTimeout(res, 1100)); await until(() => f.value === "Say hello");
  b.el.querySelector(".vx").click(); assert.equal(f.value, "Say ", "Cancel takes the live words out");
});

test("tidy and toPcm16: sherpa's capitals as a sentence with I; 16-bit little-endian, clipped", async () => {
  const V = await imp("lib/voice.js");
  assert.equal(V.tidy("AND SO I'M SURE I CAN"), "And so I'm sure I can"); assert.equal(V.tidy(""), "");
  assert.equal(V.tidy("and so, my fellow Americans."), "And so, my fellow Americans.", "a cased model's text keeps its capitals");
  const b = V.toPcm16(new Float32Array([1, -1, 2, 0])); assert.equal(b.length, 8);
  const v = new DataView(b.buffer); assert.deepEqual([v.getInt16(0, true), v.getInt16(2, true), v.getInt16(4, true), v.getInt16(6, true)], [32767, -32768, 32767, 0]);
});

test("the mic: flush() (Send while recording) stops, waits for the final words in the box, then resolves; idle resolves at once", async (t) => {
  const { createVoiceButton } = await imp("ui/voiceButton.js");
  const r = rig(t);
  const f = { value: "", selectionStart: 0, selectionEnd: 0, dispatchEvent() {}, focus() {} };
  const b = createVoiceButton({ insert: (x) => r.inserted.push(x), flash: () => {}, net: r.net, field: () => f });
  await b.flush(); assert.equal(b.active(), false);
  const mic = b.el.querySelector(".vmic");
  mic.click(); await until(() => mic.getAttribute("aria-pressed") === "true");
  assert.equal(b.active(), true);
  await b.flush();
  assert.equal(f.value, "hello there", "the final words are in before flush resolves");
  assert.equal(b.active(), false); assert.ok(r.tracks.every((tr) => tr.stopped));
});
test("every send with a mic waits for flush() first", () => {
  const rd2 = (p) => fs.readFileSync(path.join(ROOT, "web", "src", p), "utf8");
  assert.match(rd2("ui/composer.js"), /await voice\.flush\(\)/); assert.match(rd2("ui/termRaw.js"), /await voice\.flush\(\)/);
  assert.match(rd2("ui/quickNew.js"), /mic\.flush\(\)/);
});
