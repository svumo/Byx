// Voice input on the server (v2/voice.js): the WAV check, whisper-cli's text cleaned, where the program is looked for, a transcription with a fake whisper-cli
// (its arguments, the temp file deleted, a timeout, a failed exit, the queue), the status and the model download; the HTTP routes through createV2
// (GET /api/v2/voice, POST /api/v2/voice/setup, POST /api/v2/voice/transcribe with raw bytes); and a real run of whisper-cli on a spoken clip,
// skipped unless BYX_WHISPER_BIN, BYX_VOICE_MODEL and BYX_VOICE_SAMPLE name files that exist.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const V = require("../v2/voice");

/** A WAV header and silence: rate, channels, bits, seconds; cut: bytes dropped from the end. */
function wav({ rate = 16000, channels = 1, bits = 16, seconds = 1, format = 1, cut = 0 } = {}) {
  const bytes = Math.round(seconds * rate) * channels * (bits / 8), b = Buffer.alloc(44 + bytes);
  b.write("RIFF", 0, "ascii"); b.writeUInt32LE(36 + bytes, 4); b.write("WAVE", 8, "ascii");
  b.write("fmt ", 12, "ascii"); b.writeUInt32LE(16, 16); b.writeUInt16LE(format, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * (bits / 8), 28); b.writeUInt16LE(channels * (bits / 8), 32); b.writeUInt16LE(bits, 34);
  b.write("data", 36, "ascii"); b.writeUInt32LE(bytes, 40);
  return cut ? b.subarray(0, b.length - cut) : b;
}

function tmp(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-voice-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; }

/** Waits for the fake whisper-cli to be started; fails instead of waiting for ever. */
async function until(ok) { for (let i = 0; i < 2000 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok(), "whisper-cli was not started"); }

/** A data folder with a fake whisper-cli and model in their default places. */
function ready(t) {
  const dir = tmp(t), bin = path.join(dir, "voice", "bin", process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli"), model = path.join(dir, "voice", "models", V.MODEL_NAME);
  fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
  fs.mkdirSync(path.dirname(model), { recursive: true }); fs.writeFileSync(model, "model");
  return { dir, bin, model };
}

/** A fake spawn: each call is recorded; how(child, args) decides what the child does. */
function fakeSpawn(how) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 0; child.killed = null;
    child.kill = (sig) => { child.killed = sig; setImmediate(() => child.emit("close", null)); };
    const fileArg = args[args.indexOf("-f") + 1];
    calls.push({ bin, args, opts, child, fileExisted: fs.existsSync(fileArg), mode: fs.statSync(fileArg).mode & 0o777 });
    setImmediate(() => how(child, args));
    return child;
  };
  return { spawn, calls };
}
const says = (text, code = 0) => (child) => { child.stdout.emit("data", text); child.emit("close", code); };

test("parseWav: 16 kHz mono 16-bit PCM between 0.3 s and 120 s; everything else is refused in plain words", () => {
  const ok = V.parseWav(wav({ seconds: 2 }));
  assert.equal(ok.ok, true); assert.equal(ok.seconds, 2); assert.equal(ok.dataOffset, 44); assert.equal(ok.dataBytes, 64000);
  const no = (b, re) => { const r = V.parseWav(b); assert.equal(r.ok, false); assert.equal(r.code, "bad_audio"); assert.match(r.error, re); };
  no(wav({ channels: 2 }), /mono/);
  no(wav({ rate: 44100 }), /16 kHz/);
  no(wav({ bits: 8 }), /16-bit/);
  no(wav({ format: 3 }), /PCM/);
  no(wav({ seconds: 1, cut: 10 }), /cut short/);
  no(wav({ seconds: 0.2 }), /too short/);
  no(wav({ seconds: 121 }), /over 2 minutes/);
  no(Buffer.from("not a wav at all"), /not a WAV/);
  no(wav().subarray(0, 36), /no sound data/);
  no(wav().subarray(0, 20), /cut short/);
  // another chunk before data (LIST) is skipped
  const w = wav({ seconds: 1 }), list = Buffer.alloc(8 + 4); list.write("LIST", 0, "ascii"); list.writeUInt32LE(4, 4);
  assert.equal(V.parseWav(Buffer.concat([w.subarray(0, 36), list, w.subarray(36)])).ok, true);
});

test("cleanText: one trimmed line, without whisper's markers", () => {
  assert.equal(V.cleanText(" And so my fellow Americans,\n ask not.\n"), "And so my fellow Americans, ask not.");
  assert.equal(V.cleanText("[BLANK_AUDIO]\n"), "");
  assert.equal(V.cleanText(" [ Silence ]\n(music)\nhello [BLANK_AUDIO] there"), "hello there");
  assert.equal(V.cleanText(""), "");
});

test("binaryCandidates: BYX_WHISPER_BIN alone, else the data folder, then PATH; .exe on Windows", () => {
  assert.deepEqual(V.binaryCandidates({ env: { BYX_WHISPER_BIN: "/opt/w/whisper-cli", PATH: "/usr/bin" }, dataDir: "/d" }), ["/opt/w/whisper-cli"]);
  assert.deepEqual(V.binaryCandidates({ env: { PATH: "/usr/local/bin:/usr/bin" }, dataDir: "/d", platform: "linux" }),
    [path.join("/d", "voice", "bin", "whisper-cli"), path.join("/usr/local/bin", "whisper-cli"), path.join("/usr/bin", "whisper-cli")]);
  const win = V.binaryCandidates({ env: { Path: "C:\\tools;C:\\bin" }, dataDir: "/d", platform: "win32" });
  assert.equal(win.length, 3); assert.ok(win.every((p) => p.endsWith("whisper-cli.exe")), win.join(", "));
});

test("status: not ready without the program or the model; how says where to put whisper-cli", (t) => {
  const dir = tmp(t);
  const v = V.createVoice({ dataDir: dir, env: { PATH: "" } });
  const s = v.status();
  assert.deepEqual([s.ok, s.ready, s.binary, s.model, s.modelName, s.setup], [true, false, false, false, V.MODEL_NAME, "idle"]);
  assert.match(s.how, /whisper-cli/); assert.ok(s.how.includes(path.join(dir, "voice", "bin", "whisper-cli")), s.how); assert.match(s.how, /BYX_WHISPER_BIN/);
  const r = ready(t), v2 = V.createVoice({ dataDir: r.dir, env: { PATH: "" } });
  assert.deepEqual([v2.status().ready, v2.status().how], [true, ""]);
});

test("transcribe: not ready -> not_ready; bad audio -> bad_audio, before anything runs", async (t) => {
  const dir = tmp(t), f = fakeSpawn(says("x"));
  const v = V.createVoice({ dataDir: dir, env: { PATH: "" }, spawn: f.spawn });
  assert.deepEqual(await v.transcribe(wav()), { ok: false, code: "not_ready", error: "Voice input is not set up" });
  assert.equal((await v.transcribe(wav({ channels: 2 }))).code, "bad_audio");
  assert.equal(f.calls.length, 0);
});

test("transcribe: whisper-cli gets the model, the file, the threads and no timestamps; the text is cleaned; the temp file is deleted", async (t) => {
  const r = ready(t), f = fakeSpawn(says(" And so my fellow Americans,\n ask not.\n[BLANK_AUDIO]\n"));
  const v = V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f.spawn, threads: 4 });
  const out = await v.transcribe(wav({ seconds: 1 }));
  assert.deepEqual(out, { ok: true, text: "And so my fellow Americans, ask not." });
  const c = f.calls[0], file = c.args[c.args.indexOf("-f") + 1];
  assert.equal(c.bin, r.bin);
  assert.deepEqual(c.args, ["-m", r.model, "-f", file, "-t", "4", "-nt", "-np", "-l", "en"]);
  assert.equal(c.opts.shell, false);
  assert.equal(path.dirname(file), path.join(r.dir, "voice", "tmp")); assert.ok(c.fileExisted);
  assert.equal(fs.existsSync(file), false, "deleted after");
});

test("transcribe: a failed exit and a timeout (killed) are failures, and the temp file goes either way", async (t) => {
  const r = ready(t);
  const f1 = fakeSpawn((child) => { child.stderr.emit("data", "error: bad model"); child.emit("close", 3); });
  const logs = [];
  const r1 = await V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f1.spawn, log: (m) => logs.push(m) }).transcribe(wav());
  assert.deepEqual(r1, { ok: false, code: "failed", error: "Transcription failed." }); assert.ok(logs.some((m) => /exited 3: error: bad model/.test(m)));
  const f2 = fakeSpawn(() => {});      // never ends by itself
  const r2 = await V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f2.spawn, timeoutMs: 30 }).transcribe(wav());
  assert.deepEqual(r2, { ok: false, code: "timeout", error: "Transcription took too long." }); assert.equal(f2.calls[0].child.killed, "SIGKILL");
  const f3 = fakeSpawn((child) => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
  assert.equal((await V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f3.spawn }).transcribe(wav())).code, "failed");
  assert.deepEqual(fs.readdirSync(path.join(r.dir, "voice", "tmp")), [], "no temp file left");
});

test("transcribe: one at a time, three more wait, the fifth is told busy", async (t) => {
  const r = ready(t), held = [];
  const f = fakeSpawn((child) => held.push(child));
  const v = V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f.spawn });
  const runs = [1, 2, 3, 4].map(() => v.transcribe(wav()));
  assert.deepEqual(await v.transcribe(wav()), { ok: false, code: "busy", error: "Voice input is busy. Try again in a moment." });
  for (let i = 0; i < 4; i++) {
    while (held.length <= i) await new Promise((res) => setImmediate(res));
    assert.equal(f.calls.length, i + 1, "only one whisper-cli at a time");
    held[i].stdout.emit("data", "run " + i); held[i].emit("close", 0);
  }
  assert.deepEqual((await Promise.all(runs)).map((x) => x.text), ["run 0", "run 1", "run 2", "run 3"]);
});

test("setup: the model download is checked (size, sha256); a bad one fails and leaves no file; one download at a time", async (t) => {
  const dir = tmp(t); let asked = 0;
  const body = (chunks) => new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(x); c.close(); } });
  const v = V.createVoice({ dataDir: dir, env: { PATH: "" }, fetchImpl: async (url, o) => { asked++; assert.equal(url, V.MODEL_URL); assert.equal(o.redirect, "follow"); return { ok: true, status: 200, body: body([new Uint8Array(1000)]) }; } });
  const s = v.setup(); assert.equal(s.setup, "downloading");
  assert.equal(v.setup().setup, "downloading"); 
  await v._downloading();
  assert.equal(asked, 1, "one download at a time");
  const after = v.status();
  assert.equal(after.setup, "failed"); assert.match(after.error, /wrong size/); assert.equal(after.model, false);
  assert.deepEqual(fs.readdirSync(path.join(dir, "voice", "models")), [], "the .part file is removed");
  const v2 = V.createVoice({ dataDir: dir, env: { PATH: "", BYX_VOICE_MODEL: "/x/my.bin" } });
  assert.match(v2.setup().error, /BYX_VOICE_MODEL/);
});

const REAL_MODEL = process.env.BYX_VOICE_MODEL || "";
const realModelOk = !!REAL_MODEL && fs.existsSync(REAL_MODEL) && fs.statSync(REAL_MODEL).size === V.MODEL_SIZE;
test("setup: a download that matches the pinned size and sha256 is renamed into place", { skip: !realModelOk && "set BYX_VOICE_MODEL to a local copy of " + V.MODEL_NAME + " to run it" }, async (t) => {
  const dir = tmp(t);
  const v = V.createVoice({ dataDir: dir, env: { PATH: "" }, fetchImpl: async () => ({ ok: true, status: 200, body: require("stream").Readable.toWeb(fs.createReadStream(REAL_MODEL)) }) });
  v.setup(); await v._downloading();
  const s = v.status();
  assert.deepEqual([s.setup, s.model, s.pct, s.error], ["idle", true, 100, ""]);
  assert.equal(fs.statSync(path.join(dir, "voice", "models", V.MODEL_NAME)).size, V.MODEL_SIZE);
});

// ---- the routes, through createV2 (as test/v2-wiring.test.js drives it)
function rig(t, voice) {
  const { createV2 } = require("../v2");
  const dir = tmp(t);
  const v2 = createV2({ dataDir: path.join(dir, "data"), home: dir, projScan: () => [], bcast: () => {}, log: () => {}, voice,
    sendJson: (res, code, o) => { res.code = code; res.body = o; return res; },
    writeAllowed: (req, re = /^application\/json/i) => req.headers["x-byx"] === "1" && re.test(String(req.headers["content-type"] || "")) });
  t.after(() => { try { v2.stop(); } catch { /* not started */ } });
  const call = (method, url, body, headers) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = headers || {}; req.destroy = () => {}; req.resume = () => {};
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; } };
    Promise.resolve(v2.handleApi(req, res, new URL(url, "http://x"))).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", body); req.emit("end"); });
  });
  return { call };
}
const RAW = { "x-byx": "1", "content-type": "application/octet-stream" };

test("routes: GET status, POST setup, POST transcribe with raw bytes (the upload write check); 400, 413, 429, 503 answers", async (t) => {
  const r = ready(t), f = fakeSpawn(says("hello there"));
  const voice = V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f.spawn, fetchImpl: async () => { throw new Error("offline"); } });
  const { call } = rig(t, voice);
  let res = await call("GET", "/api/v2/voice"); assert.equal(res.code, 200); assert.equal(res.body.ready, true);
  res = await call("POST", "/api/v2/voice/transcribe", wav(), RAW); assert.equal(res.code, 200, JSON.stringify(res.body)); assert.deepEqual(res.body, { ok: true, text: "hello there" });
  res = await call("POST", "/api/v2/voice/transcribe", wav(), { "x-byx": "1", "content-type": "application/json" }); assert.equal(res.code, 403, "a JSON content type is not an upload");
  res = await call("POST", "/api/v2/voice/transcribe", wav(), { "content-type": "application/octet-stream" }); assert.equal(res.code, 403, "no X-Byx");
  res = await call("GET", "/api/v2/voice/transcribe"); assert.equal(res.code, 405);
  res = await call("POST", "/api/v2/voice/transcribe", wav({ channels: 2 }), RAW); assert.equal(res.code, 400); assert.match(res.body.error, /mono/);
  res = await call("POST", "/api/v2/voice/transcribe", Buffer.alloc(10), { ...RAW, "content-length": String(5 * 1024 * 1024) }); assert.equal(res.code, 413); assert.equal(res.headers.Connection, "close");
  res = await call("POST", "/api/v2/voice/transcribe", Buffer.alloc(4 * 1024 * 1024 + 1), RAW); assert.equal(res.code, 413, "over 4 MB while reading");
  res = await call("POST", "/api/v2/voice/setup", "{}", { "x-byx": "1", "content-type": "application/json" }); assert.equal(res.code, 200); assert.equal(res.body.ok, true);
  res = await call("POST", "/api/v2/voice/setup", "{}", {}); assert.equal(res.code, 403);
  const empty = tmp(t), { call: call2 } = rig(t, V.createVoice({ dataDir: empty, env: { PATH: "" } }));
  res = await call2("POST", "/api/v2/voice/transcribe", wav(), RAW); assert.equal(res.code, 503); assert.deepEqual(res.body, { ok: false, code: "not_ready", error: "Voice input is not set up" });
  assert.equal(V.httpStatusOf({ ok: false, code: "busy" }), 429); assert.equal(V.httpStatusOf({ ok: false, code: "timeout" }), 500);
});

// ---- the real thing: whisper-cli on a spoken clip
const E = process.env, realOk = !!(E.BYX_WHISPER_BIN && E.BYX_VOICE_MODEL && E.BYX_VOICE_SAMPLE && [E.BYX_WHISPER_BIN, E.BYX_VOICE_MODEL, E.BYX_VOICE_SAMPLE].every((p) => fs.existsSync(p)));
test("real whisper-cli: the JFK clip comes back as its words", { skip: !realOk && "set BYX_WHISPER_BIN, BYX_VOICE_MODEL and BYX_VOICE_SAMPLE to run it", timeout: 120000 }, async (t) => {
  const dir = tmp(t);
  const v = V.createVoice({ dataDir: dir, env: { BYX_WHISPER_BIN: E.BYX_WHISPER_BIN, BYX_VOICE_MODEL: E.BYX_VOICE_MODEL, PATH: E.PATH } });
  assert.equal(v.status().ready, true);
  const r = await v.transcribe(fs.readFileSync(E.BYX_VOICE_SAMPLE));
  assert.equal(r.ok, true, JSON.stringify(r)); assert.match(r.text, /ask not what your country/i);
});


// ---- review fixes: a write failure in the download, the wait for a killed whisper-cli, the small environment, the queue check before reading
test("setup: a write error (a full disk) ends the download as failed, with no path in the reason, and removes the .part file", async (t) => {
  const dir = tmp(t);
  const { Writable } = require("stream");
  const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1000)); c.enqueue(new Uint8Array(1000)); c.close(); } });
  const v = V.createVoice({ dataDir: dir, env: { PATH: "" }, fetchImpl: async () => ({ ok: true, status: 200, body }),
    createWriteStream: (p) => { fs.writeFileSync(p, "x"); return new Writable({ write(_c, _e, cb) { cb(Object.assign(new Error("ENOSPC: no space left on device, write '" + p + "'"), { code: "ENOSPC" })); } }); } });
  v.setup(); await v._downloading();
  const s = v.status();
  assert.equal(s.setup, "failed"); assert.match(s.error, /could not be saved \(ENOSPC\)/); assert.ok(!s.error.includes(dir), "no path in the reason");
  assert.deepEqual(fs.readdirSync(path.join(dir, "voice", "models")), []);
});

test("timeout: the result waits for the killed whisper-cli to close (or 5 s at most), and the next one starts only after", async (t) => {
  const r = ready(t), order = [];
  const f = fakeSpawn((child, args) => { if (f.calls.length === 1) { child.kill = (sig) => { child.killed = sig; setTimeout(() => { order.push("closed"); child.emit("close", null); }, 30); }; } else says("second")(child); });
  const v = V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f.spawn, timeoutMs: 10 });
  const a = v.transcribe(wav()).then((x) => { order.push("first done"); return x; }), b = v.transcribe(wav());
  assert.equal((await a).code, "timeout"); assert.deepEqual(order, ["closed", "first done"]);
  assert.equal((await b).text, "second");
  const g = fakeSpawn((child) => { child.kill = () => {}; });      // never closes: given up after killWaitMs
  const out = await V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: g.spawn, timeoutMs: 10, killWaitMs: 20 }).transcribe(wav());
  assert.equal(out.code, "timeout");
});

test("whisper-cli runs with a small environment; a spawn that throws is a failure; the temp folder is emptied at start", async (t) => {
  const r = ready(t), f = fakeSpawn(says("ok"));
  const env = { PATH: "/usr/bin", HOME: "/home/x", LANG: "C.UTF-8", BYX_SECRET: "s3cret", ANTHROPIC_API_KEY: "k" };
  await V.createVoice({ dataDir: r.dir, env: { ...env, BYX_WHISPER_BIN: r.bin }, spawn: f.spawn }).transcribe(wav());
  assert.deepEqual(f.calls[0].opts.env, { PATH: "/usr/bin", HOME: "/home/x", LANG: "C.UTF-8" });
  assert.deepEqual(V.childEnv({ Path: "C:\\w", SystemRoot: "C:\\Windows", TEMP: "C:\\t", SECRET: "x" }, "win32"), { Path: "C:\\w", SystemRoot: "C:\\Windows", TEMP: "C:\\t" });
  const thrown = await V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: () => { throw new Error("EAGAIN"); } }).transcribe(wav());
  assert.deepEqual(thrown, { ok: false, code: "failed", error: "Could not start whisper-cli." });
  fs.mkdirSync(path.join(r.dir, "voice", "tmp"), { recursive: true }); fs.writeFileSync(path.join(r.dir, "voice", "tmp", "left.wav"), "x");
  V.createVoice({ dataDir: r.dir, env: { PATH: "" } });
  assert.equal(fs.existsSync(path.join(r.dir, "voice", "tmp", "left.wav")), false);
});

test("busy() before the upload is read (the route answers 429 without reading), and a request that went away loses its turn", async (t) => {
  const r = ready(t), held = [];
  const f = fakeSpawn((child) => held.push(child));
  const v = V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f.spawn });
  const first = v.transcribe(wav());
  let left = false; const second = v.transcribe(wav(), { gone: () => left });
  const rest = [v.transcribe(wav()), v.transcribe(wav())];
  assert.equal(v.busy(), true);
  let read = false;
  const res = await new Promise((resolve) => {
    const { createV2 } = require("../v2");
    const v2 = createV2({ dataDir: path.join(tmp(t), "d"), home: tmp(t), projScan: () => [], bcast: () => {}, log: () => {}, voice: v, sendJson: (res2, code, o) => { res2.code = code; res2.body = o; return res2; }, writeAllowed: (req, re = /json/) => re.test(req.headers["content-type"] || "") && req.headers["x-byx"] === "1" });
    const req = new EventEmitter(); req.method = "POST"; req.headers = RAW; req.resume = () => {}; req.on = ((on) => function (ev, fn) { if (ev === "data") read = true; return on.call(this, ev, fn); })(req.on);
    const out = { headers: {}, setHeader(k, val) { this.headers[k] = val; } };
    Promise.resolve(v2.handleApi(req, out, new URL("http://x/api/v2/voice/transcribe"))).then(() => resolve(out));
  });
  assert.equal(res.code, 429); assert.equal(read, false, "the body was not read");
  left = true;
  await until(() => !(!held.length));
  held[0].stdout.emit("data", "one"); held[0].emit("close", 0);
  assert.equal((await first).text, "one");
  assert.equal((await second).code, "gone"); 
  await until(() => !(held.length < 2));
  assert.equal(f.calls.length, 2, "the request that went away never ran");
  for (const c of held.slice(1)) { c.stdout.emit("data", "x"); c.emit("close", 0); }
  await until(() => !(held.length < 3));
  held[2].stdout.emit("data", "x"); held[2].emit("close", 0);
  await Promise.all(rest);
});

test("transcribe partial (the live words): never waits in the queue, busy at once while one runs; over 30 s is refused", async (t) => {
  const r = ready(t), held = [];
  const f = fakeSpawn((child) => held.push(child));
  const v = V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f.spawn });
  assert.equal(v.busy(true), false);
  const first = v.transcribe(wav(), { partial: true });
  await until(() => !(!held.length));
  assert.equal(v.busy(true), true, "a partial would be refused"); assert.equal(v.busy(), false, "a final one would still wait");
  assert.equal((await v.transcribe(wav(), { partial: true })).code, "busy");
  held[0].stdout.emit("data", "live words"); held[0].emit("close", 0);
  assert.equal((await first).text, "live words");
  assert.equal(V.parseWav(wav({ seconds: 31 })).ok, true);
  assert.equal((await v.transcribe(wav({ seconds: 31 }), { partial: true })).code, "bad_audio");
});

test("promptOf: the words before, one line, control characters out, the last 200 characters; given to whisper-cli as --prompt", async (t) => {
  assert.equal(V.promptOf(" a\n b\u0007c "), "a b c");
  assert.equal(V.promptOf("x".repeat(300)).length, 200); assert.equal(V.promptOf(undefined), "");
  const r = ready(t), held = [];
  const f = fakeSpawn((child) => held.push(child));
  const v = V.createVoice({ dataDir: r.dir, env: { PATH: "" }, spawn: f.spawn });
  const p = v.transcribe(wav(), { prompt: "Ask not." });
  await until(() => !(!held.length));
  held[0].emit("close", 0); await p;
  const args = f.calls[0].args || f.calls[0][1];
  assert.deepEqual(args.slice(-2), ["--prompt", "Ask not."]);
});

test("voice-live: textFrom keeps the words after a second; status needs the module and the model; a fake helper answers pushes, end closes", async (t) => {
  const L = require("../v2/voice-live");
  assert.equal(L.textFrom([" AND", " SO", " MY", " FE", "LL", "OW"], [0.5, 1, 1.5, 2, 2.1, 2.2], 1.2), "MY FELLOW");
  assert.equal(L.textFrom([], [], 0), "");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-live-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const { EventEmitter } = require("events");
  const fork = () => { const c = new EventEmitter(); c.pid = 0; c.kill = () => { c.killed = true; }; c.send = (m) => { sent.push(m); if (m.op === "audio") setImmediate(() => c.emit("message", { op: "text", id: m.id, seq: m.seq, tokens: [" HI", " THERE"], ts: [0.1, 0.5] })); }; setImmediate(() => c.emit("message", { op: "ready" })); return c; };
  const off = L.createVoiceLive({ dataDir: dir, env: { BYX_SHERPA_MODULE: "x" }, fork });
  assert.equal(off.status().live, false, "no model yet");
  assert.equal((await off.push("abcdefgh12", Buffer.alloc(320))).code, "not_ready");
  fs.mkdirSync(path.join(dir, "voice", "models", L.MODEL_DIR), { recursive: true }); fs.writeFileSync(path.join(dir, "voice", "models", L.MODEL_DIR, "tokens.txt"), "x");
  const v = L.createVoiceLive({ dataDir: dir, env: { BYX_SHERPA_MODULE: "x" }, fork, idleMs: 50 });
  assert.equal(v.status().live, true);
  assert.equal((await v.push("bad id!", Buffer.alloc(320))).code, "bad_audio");
  assert.equal((await v.push("abcdefgh12", Buffer.alloc(3))).code, "bad_audio", "odd byte count");
  assert.deepEqual(await v.push("abcdefgh12", Buffer.alloc(320)), { ok: true, text: "HI THERE" });
  assert.deepEqual(await v.push("abcdefgh12", Buffer.alloc(320), 0.3), { ok: true, text: "THERE" });
  assert.deepEqual(sent.filter((m) => m.op === "open").length, 1, "one stream per recording");
  v.end("abcdefgh12"); assert.equal(sent.at(-1).op, "close");
  await new Promise((r) => setTimeout(r, 120)); assert.equal(v._running(), false, "the helper stops when idle");
});

test("voice-live: punctuation tokens join without a space before them; final closes the stream", async (t) => {
  const L = require("../v2/voice-live");
  assert.equal(L.textFrom([" And", " ", "so", " you", ".", " ", " Ask"], [0, 0.1, 0.1, 0.2, 0.3, 0.4, 0.5]), "And so you. Ask");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-live-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "voice", "models", L.MODEL_DIR), { recursive: true }); fs.writeFileSync(path.join(dir, "voice", "models", L.MODEL_DIR, "tokens.txt"), "x");
  const sent = [];
  const fork = () => { const c = new EventEmitter(); c.kill = () => {}; c.send = (m) => { sent.push(m); if (m.op === "audio") setImmediate(() => c.emit("message", { op: "text", id: m.id, seq: m.seq, tokens: [" Hi", "."], ts: [0.1, 0.2] })); }; setImmediate(() => c.emit("message", { op: "ready" })); return c; };
  const v = L.createVoiceLive({ dataDir: dir, env: { BYX_SHERPA_MODULE: "x" }, fork });
  assert.deepEqual(await v.push("abcdefgh12", Buffer.alloc(320), 0, true), { ok: true, text: "Hi." });
  assert.equal(sent.at(-1).final, true);
  await v.push("abcdefgh12", Buffer.alloc(320));
  assert.equal(sent.filter((m) => m.op === "open").length, 2, "a final piece closes the stream; the next push opens a new one");
  v._stop();
});
