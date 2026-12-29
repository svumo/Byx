// The mic beside Send (voice input). Tap to record, tap again to stop; the speech becomes text at the cursor (lib/voice.js, v2/voice.js).
// Nothing is sent by itself: the person reads the text and sends it. While recording the button turns red, the time shows beside it ("0:07") with a small
// Cancel (x); Escape cancels too, and it stops by itself at 2 minutes. Not set up on the server: one line naming Settings, Voice input, and no recording.
// Build choice: the hosts' flash lines are text only, so that line and the button's title name the place in Settings; there is no link and no second-tap jump.
// iOS: getUserMedia is called straight from the tap (never after a network wait). The status is read when the button is made and on hover or focus; when it
// is not known yet at the tap, the microphone and the status are asked at the same time, and a "not set up" answer stops the tracks again.
// cancel() ends whatever is going on (starting, recording or transcribing) and nothing is inserted afterwards: hosts call it when the box leaves the screen or
// moves to another chat. A button taken out of the page cancels itself too. Every exit stops the tracks (the mic light goes off) and drops the Escape listener.
// Live words: while recording, about once a second the recording so far is decoded and the part not yet settled (at most ~20 s) is sent as a partial
// (never queued; a busy answer just skips that tick). The words appear in the text box itself (field(), lib/voice.js liveText) between what was before
// and after the cursor. Past 20 s unsettled, the audio up to the quietest moment between 8 s and 20 s gets a full pass and is settled. Stop transcribes
// only the rest, so the final text is the settled parts plus the tail. Editing the box while speaking stops the live words; the final text then goes in
// at the cursor as before. Cancel takes the live words out again.
// Send while recording: hosts call flush() first. It stops the recording, waits for the final words to be in the box (or for a running
// transcription), and resolves; starting (the browser still asking for the mic) is cancelled. Idle resolves at once. So nothing types after a send.
// The streaming model's text is the final one when every piece of the recording reached it (f.ok): Stop sends the last piece with final and
// uses the answer at once, no whisper pass. A failed piece, or no streaming model, means whisper as before. In that mode nothing is settled.
// Faster live words: when the server has sherpa-onnx (status.live, v2/voice-live.js), the microphone is also tapped as 16 kHz pieces (lib/voice.js
// pcmTap) and sent about every 150 ms; the answer (the words after the settled part) shows within ~0.3 s. whisper partials are then not sent; the
// settling at pauses and the final whisper pass stay the same, so the text that stays is whisper's. Any failure of the live words falls back to the partials.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { localNet } from "../lib/net.js";
import { WORDS, MAX_SECONDS, MIN_SECONDS, RATE, elapsed, pickMime, decode16k, encodeWav, quietCut, liveText, transcribe, voiceStatus, cachedStatus, insertAt, audioCtx, pcmTap, livePush, liveEnd, liveWarm, tidy } from "../lib/voice.js";

const TITLE = "Voice input", STOP_TITLE = "Stop and insert the text";
const PUSH_MS = 150, LIVE_MS = 1000, SETTLE_AT = 20 * RATE, CUT_FROM = 8 * RATE;
const join = (a, b) => (a && b ? a + " " + b : a || b);

/**
 * insert(text): put the words in the box at its cursor. flash(kind, text): one short line ("err" for a problem). net: where the chat runs (lib/net.js).
 * field(): the text box, for the live words while speaking (none: only the final words, through insert). Returns { el, cancel }.
 * @param {{ insert: (t: string) => void, flash?: (kind: string, text: string) => void, net?: import("../lib/net.js").Net, field?: () => any }} o
 */
export function createVoiceButton({ insert, flash = () => {}, net = localNet, field = () => null }) {
  /** @type {"idle" | "starting" | "rec" | "busy"} */
  let state = "idle";
  let gen = 0, stream = null, rec = null, tick = 0, started = 0, idleTitle = TITLE;
  let live = liveText(null), liveTick = 0, inflight = null, settled = "", settledAt = 0, seen = 0;
  let waiters = [];      // flush() callers, resolved when the recording's words are in (or it ended without any)
  const settleWaiters = () => { const w = waiters; waiters = []; for (const f of w) f(); };
  let fast = null;      // the sherpa live words of this recording: { id, ctx, tap, pending, pushing, timer, on, started }
  const noFocus = (e) => e.preventDefault();      // a tap keeps the text box's focus and cursor
  const time = h("span", { class: "vtime", "aria-live": "off", hidden: true });
  const x = h("button", { class: "iconbtn vx", type: "button", "aria-label": "Cancel voice input", title: "Cancel", hidden: true, onMousedown: noFocus, onClick: () => cancel() }, icon("x", 14));
  const mic = h("button", { class: "iconbtn vmic", type: "button", "aria-label": TITLE, "aria-pressed": "false", title: TITLE, onMousedown: noFocus, onClick: () => tap() }, icon("mic", 16));
  const el = h("span", { class: "vbtn" }, time, x, mic);
  function titleFrom(st) { idleTitle = st && !st.ready ? TITLE + ": not set up (Settings, Voice input)" : TITLE; if (state === "idle" || state === "starting") mic.title = idleTitle; }
  const peek = () => { if (!cachedStatus(net)) voiceStatus(net).then(titleFrom, () => {}); };
  const warm = () => voiceStatus(net).then((st) => { if (st && st.live) liveWarm(net); }, () => {});      // the live words' model loads before the tap
  mic.addEventListener("pointerenter", peek); mic.addEventListener("focus", peek);
  mic.addEventListener("pointerenter", warm); mic.addEventListener("focus", warm); mic.addEventListener("pointerdown", warm);
  peek();

  function draw() {
    const on = state === "rec", busy = state === "busy";
    el.classList.toggle("is-rec", on); el.classList.toggle("is-busy", busy);
    mic.setAttribute("aria-pressed", String(on));
    mic.setAttribute("aria-label", on ? STOP_TITLE : TITLE);
    mic.title = on ? STOP_TITLE : busy ? "Transcribing…" : idleTitle;
    mic.replaceChildren(icon(on ? "stop" : "mic", 16));
    if (busy) mic.setAttribute("aria-busy", "true"); else mic.removeAttribute("aria-busy");
    time.hidden = !(on || busy); x.hidden = !on;
    time.textContent = on ? elapsed(Date.now() - started) : busy ? "Transcribing…" : "";
  }
  const say = (t) => flash("err", t);
  const gone = () => el.isConnected === false;      // the box left the page
  const onKey = (e) => { if (e.key === "Escape" && (state === "rec" || state === "starting")) { e.preventDefault(); e.stopPropagation(); cancel(); } };
  const stopTracks = (s) => { if (s) for (const t of s.getTracks()) { try { t.stop(); } catch { /* stopped */ } } };
  /** Back to idle: the timer, the tracks and the Escape listener go, on every way out. */
  function endFast() { const f = fast; fast = null; if (!f) return; clearInterval(f.timer); if (f.tap) f.tap.stop(); else if (f.ctx) { try { f.ctx.close(); } catch { /* closed */ } } if (f.started) liveEnd(net, f.id); }
  function reset() {
    clearInterval(tick); tick = 0; clearInterval(liveTick); liveTick = 0; endFast();
    stopTracks(stream); stream = null; rec = null;
    try { document.removeEventListener("keydown", onKey, true); } catch { /* no document */ }
    state = "idle"; draw();
  }

  function tap() {
    if (state === "rec") return stop();
    if (state !== "idle") return;
    const g = /** @type {any} */ (globalThis), md = g.navigator && g.navigator.mediaDevices;
    if (g.isSecureContext === false || !md || typeof md.getUserMedia !== "function") return say(WORDS.insecure);
    if (typeof g.MediaRecorder !== "function") return say(WORDS.noRecorder);
    const known = cachedStatus(net);
    if (known && !known.ready) { voiceStatus(net, true).then(titleFrom, () => {}); return say(WORDS.notSetUp); }      // asked again, in case it was set up meanwhile
    const my = ++gen;
    state = "starting";
    endFast();
    const ctx = !known || known.live ? audioCtx() : null;      // made in the tap, or iOS keeps it suspended
    if (ctx) fast = { id: Array.from({ length: 16 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join(""), ctx, tap: null, pending: [], pushing: false, timer: 0, on: false, started: false, ok: true };
    document.addEventListener("keydown", onKey, true);
    let gum;
    try { gum = md.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }      // straight from the tap (iOS)
    catch (e) { gum = Promise.reject(e); }
    const ready = known ? Promise.resolve(known) : voiceStatus(net).catch(() => null);
    begin(my, gum, ready);
  }
  async function begin(my, gum, ready) {
    let s;
    try { s = await gum; }
    catch (e) {
      if (my !== gen) return;
      reset(); const n = e && e.name;
      return say(n === "NotAllowedError" || n === "SecurityError" ? WORDS.blocked : n === "NotFoundError" || n === "OverconstrainedError" ? WORDS.noMic : WORDS.micFailed);
    }
    if (my !== gen) { stopTracks(s); return; }      // cancelled while the browser was asking
    stream = s;
    const st = await ready;
    if (my !== gen) return;      // cancel() already stopped the tracks
    titleFrom(st);
    if (!st || !st.ready) { reset(); voiceStatus(net, true).then(titleFrom, () => {}); return say(st ? WORDS.notSetUp : WORDS.offline); }
    const g = /** @type {any} */ (globalThis);
    let r;
    try { const mime = pickMime((t) => g.MediaRecorder.isTypeSupported(t)); r = mime ? new g.MediaRecorder(s, { mimeType: mime }) : new g.MediaRecorder(s); }
    catch { reset(); return say(WORDS.noRecorder); }
    const chunks = [];
    let finished = false;
    live = liveText((() => { try { return field(); } catch { return null; } })()); settled = ""; settledAt = 0; seen = 0; inflight = null;
    r.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    r.onstop = () => { stopTracks(s); if (finished) return; finished = true; finish(my, r, chunks).finally(settleWaiters); };      // the recorder first, then the tracks
    rec = r;
    try { r.start(1000); } catch { reset(); return say(WORDS.micFailed); }
    started = Date.now(); state = "rec";
    tick = setInterval(() => { if (gone()) cancel(); else if (Date.now() - started >= MAX_SECONDS * 1000) stop(); else draw(); }, 250);
    if (fast && st.live) {
      const f = fast;
      f.tap = pcmTap(f.ctx, s, (b) => { if (f.on) f.pending.push(b); });
      if (f.tap) { f.on = true; f.timer = setInterval(() => pushFast(my, f), PUSH_MS); }
      else endFast();
    } else endFast();
    liveTick = setInterval(() => liveStep(my, r, chunks), LIVE_MS);
    draw();
  }
  /** One live tick: decode the recording so far; settle a long stretch at a pause, else show a partial of what is not settled yet. One at a time. */
  /** Sends what the tap gathered since the last piece (one at a time) and shows the answer. A failure turns the live words off for this recording. */
  function pushFast(my, f) {
    if (f !== fast || !f.on || f.pushing || !f.pending.length || my !== gen || state !== "rec") return;
    let n = 0; for (const b of f.pending) n += b.length;
    const pcm = new Uint8Array(n); let at = 0; for (const b of f.pending) { pcm.set(b, at); at += b.length; }
    f.pending = []; f.pushing = true; f.started = true;
    livePush(net, f.id, pcm, settledAt / RATE).then((out) => {
      f.pushing = false;
      if (!out.ok) f.ok = false;      // a piece is missing: the final text comes from whisper
      if (f !== fast || my !== gen || state !== "rec") return;
      if (!out.ok) { if (out.code !== "offline" && out.code !== "timeout") endFast(); return; }
      live.show(join(settled, tidy(out.text)));
    });
  }
  function liveStep(my, r, chunks) {
    if (inflight || state !== "rec" || my !== gen || chunks.length === seen || !live.alive()) return;
    seen = chunks.length;
    if (fast && fast.on && fast.ok) return;      // the streaming model has the whole recording: nothing to settle
    const type = r.mimeType || (chunks[0] && chunks[0].type) || "";
    inflight = (async () => {
      let samples;
      try { samples = await decode16k(new Blob(chunks, type ? { type } : undefined)); } catch { return; }      // a prefix this browser can't decode: the final pass still works
      if (my !== gen) return;
      if (samples.length - settledAt > SETTLE_AT) { await settle(my, samples, quietCut(samples, settledAt + CUT_FROM, settledAt + SETTLE_AT)); return; }
      if ((samples.length - settledAt) / RATE < MIN_SECONDS) return;
      const out = await transcribe(encodeWav(samples.subarray(settledAt), RATE), net, { partial: true, prompt: settled });
      if (my !== gen || state !== "rec") return;
      if (out.ok) live.show(join(settled, out.text));
    })().catch(() => {}).finally(() => { inflight = null; });
  }
  /** The full pass on samples[settledAt..cut): its words are settled and the next partials start at cut. */
  async function settle(my, samples, cut) {
    const out = await transcribe(encodeWav(samples.subarray(settledAt, cut), RATE), net, { prompt: settled });
    if (my !== gen || !out.ok) return;
    settled = join(settled, out.text); settledAt = cut;      // the box keeps the last partial until the next one (no flicker back to fewer words)
  }
  function stop() {
    if (state !== "rec" || !rec) return;
    const r = rec;
    clearInterval(tick); tick = 0; clearInterval(liveTick); liveTick = 0;
    if (fast && fast.on && fast.ok) { const f = fast; clearInterval(f.timer); f.on = false; if (f.tap) { f.tap.stop(); f.tap = null; } }      // kept for the final piece (finish)
    else endFast();
    state = "busy"; draw();
    try { r.stop(); } catch { stopTracks(stream); if (r.onstop) r.onstop(); }
  }
  /** Ends a recording (or the wait for the microphone, or a transcription) with nothing inserted. */
  function cancel() {
    if (state === "idle") return;
    gen++;
    const r = rec;
    if (r) { r.onstop = null; try { if (r.state !== "inactive") r.stop(); } catch { /* stopped */ } }
    live.drop(); live = liveText(null);
    reset(); settleWaiters();
  }
  async function finish(my, r, chunks) {
    if (my !== gen) return;
    stream = null;
    try { document.removeEventListener("keydown", onKey, true); } catch { /* no document */ }
    const type = r.mimeType || (chunks[0] && chunks[0].type) || "";
    const blob = new Blob(chunks, type ? { type } : undefined);
    state = "busy"; draw();
    if (inflight) await inflight;      // a live pass still running settles first, so the tail starts after it
    if (my !== gen) return;
    const f = fast;
    if (f && f.ok && f.started) {      // the streaming model heard all of it: its text is the final one
      for (let i = 0; i < 250 && f.pushing; i++) await new Promise((res) => setTimeout(res, 20));
      let n = 0; for (const b of f.pending) n += b.length;
      const pcm = new Uint8Array(n); let at = 0; for (const b of f.pending) { pcm.set(b, at); at += b.length; }
      f.pending = [];
      const out = f.ok && !f.pushing ? await livePush(net, f.id, pcm, 0, true) : { ok: false };
      if (my !== gen) return;
      if (fast === f) fast = null;      // the final piece closed it on the server
      const text = out.ok ? tidy(out.text) : "";
      if (text) {
        const lv = live; live = liveText(null);
        reset();
        if (gone()) return;
        if (!lv.finish(text)) insert(text);
        return;
      }
    } else endFast();
    let samples = null;
    try { samples = await decode16k(blob); if (my !== gen) return; if (samples.length / RATE < MIN_SECONDS) { live.drop(); reset(); return say(WORDS.tooShort); } }
    catch { if (my !== gen) return; live.drop(); reset(); return say(WORDS.unreadable); }
    const tail = samples.subarray(Math.min(settledAt, samples.length));
    const out = tail.length / RATE >= MIN_SECONDS ? await transcribe(encodeWav(tail, RATE), net, { prompt: settled }) : { ok: true, text: "" };
    if (my !== gen) return;      // cancelled (another chat, the box closed): the words go nowhere
    const lv = live; live = liveText(null);
    reset();
    if (gone()) return;
    if (!out.ok && !settled) { lv.drop(); return say(out.error); }
    const text = join(settled, out.ok ? out.text : "");
    if (!out.ok) say(out.error);
    if (!text) { lv.drop(); return flash("", WORDS.nothing); }
    if (!lv.finish(text)) insert(text);
  }
  /** Before a send: the recording stops and its final words go in first; resolves when they are in (at most 15 s). */
  function flush() {
    if (state === "idle") return Promise.resolve();
    if (state === "starting") { cancel(); return Promise.resolve(); }
    const p = new Promise((resolve) => { waiters.push(resolve); setTimeout(resolve, 15000); });
    if (state === "rec") stop();
    return p;
  }
  draw();
  return { el, cancel, flush, active: () => state !== "idle" };
}

/**
 * The mic for a plain text field (a textarea or input with its own Send button): the words go in at that field's cursor (an input event follows, so a
 * host that keeps the text in a variable sees it). target(): the field now; a screen that redraws its box keeps one button and points it at the new field,
 * so a redraw does not end a recording. Returns { el, cancel }.
 * @param {() => any} target @param {(kind: string, text: string) => void} [flash] @param {import("../lib/net.js").Net} [net]
 */
export function fieldMic(target, flash = () => {}, net = localNet) {
  return createVoiceButton({ insert: (t) => { const f = target(); if (f) insertAt(f, t); }, flash, net, field: target });
}
