// The sound for lib/doneSound.js: a soft two-note chime (E5 then A5, about 350 ms) made with Web Audio, so there is no audio file and the app's CSP needs no change.
// One AudioContext, made only when sound is wanted: the setting is on, or the test button was pressed (never at load, never while the setting is off).
// Browsers keep audio silent until the page has had a click or a key: unlockAudio() waits for such a gesture and wakes the context. A chime is never queued on a silent context:
// playChime() plays only when the context is running right now and drops the chime otherwise, so nothing plays late, all at once, on the next click.
// The context does not stay running: it is suspended a moment after a chime (or after being woken) and woken again for the next one, and releaseAudio() closes it when the setting goes off,
// so Byx is not left holding the sound device or shown as playing audio.
// With no AudioContext (node, an old webview, or a constructor that throws) everything here does nothing. Every call is wrapped, so a sound can never break the page.

let ctx = null;
let unlocked = false;      // this page has had a running context, so a later resume() needs no new click
let busy = 0;              // chimes still sounding
let idleTimer = 0;
const IDLE_MS = 1500, TAIL_MS = 450;
const Ctor = () => { try { return globalThis.AudioContext || globalThis.webkitAudioContext || null; } catch { return null; } };
function context() {
  if (ctx) return ctx;
  try { const C = Ctor(); if (!C) return null; ctx = new C(); return ctx; } catch { ctx = null; return null; }      // a constructor that throws (no audio device, a blocked webview) is the same as no audio
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Asks a suspended (or "interrupted", Safari) context to run. Resolves when it does, or after maxMs: a browser that has had no gesture keeps the promise pending, and we do not wait for it. */
async function wake(c, maxMs = 300) {
  if (!c) return;
  if (c.state !== "running") { try { const p = c.resume(); if (p && p.then) await Promise.race([p.catch(() => {}), sleep(maxMs)]); } catch { /* ignore */ } }
  if (c.state === "running") unlocked = true;
}
/** Suspends the context when no chime is sounding. */
function idle(c) { try { if (c === ctx && !busy && c.state === "running") { const p = c.suspend(); if (p && p.catch) p.catch(() => {}); } } catch { /* ignore */ } }
function idleLater(c, ms = IDLE_MS) { try { clearTimeout(idleTimer); idleTimer = setTimeout(() => idle(c), ms); } catch { /* ignore */ } }

/** True when a chime started now would sound: the context is running, or this page has already had it running (so resume() is allowed without a new click). Makes no context. */
export function canPlayNow() {
  try { return !!ctx && ctx.state !== "closed" && (ctx.state === "running" || unlocked); } catch { return false; }
}

/** Makes the context and wakes it. Call it from a click or key handler, so the browser counts it as a user action (turning the setting on, the test button). */
export function primeAudio() {
  try { const c = context(); if (!c) return false; wake(c).then(() => { if (unlocked) idleLater(c); }, () => {}); return true; } catch { return false; }
}

/** Closes the context (the setting went off, or the test button was used with it off). The next sound makes a new one, which needs a click again. */
export function releaseAudio() {
  try {
    const c = ctx; ctx = null; unlocked = false; busy = 0; clearTimeout(idleTimer);
    if (c && c.state !== "closed") { const p = c.close(); if (p && p.catch) p.catch(() => {}); }
  } catch { /* ignore */ }
}

/** Plays the chime once, only when audio is running now. Resolves true when it was started, false when it was dropped (no audio, or the browser has the page silenced). */
export async function playChime() {
  try {
    const c = context(); if (!c) return false;
    await wake(c);
    if (c.state !== "running") return false;
    const t0 = c.currentTime + 0.02;
    for (const [freq, at] of [[659.25, 0], [880, 0.14]]) {
      const osc = c.createOscillator(), gain = c.createGain(), t = t0 + at;
      osc.type = "sine"; osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t); gain.gain.linearRampToValueAtTime(0.16, t + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.21);
      osc.connect(gain); gain.connect(c.destination);
      osc.start(t); osc.stop(t + 0.24);
    }
    busy++; setTimeout(() => { busy = Math.max(0, busy - 1); idle(c); }, TAIL_MS);      // suspended once the chime has ended
    return true;
  } catch { return false; }
}

/**
 * Listens on doc for pointerdown and keydown and, while wanted() is true (the setting is on), makes the AudioContext and wakes it if it is not running.
 * The listeners stay (a key the browser does not count as a user action, Shift or Ctrl alone, wakes nothing; and the context is suspended again after each chime, so the next click wakes it);
 * while wanted() is false they do nothing at all. Returns a function that removes them.
 */
export function unlockAudio(doc, wanted = () => true) {
  try {
    if (!doc || !doc.addEventListener || !Ctor()) return () => {};
    const off = () => { try { doc.removeEventListener("pointerdown", go, true); doc.removeEventListener("keydown", go, true); } catch { /* ignore */ } };
    const go = async () => {
      try {
        if (!wanted()) return;
        const c = context(); if (!c) return;
        if (c.state === "running") return;
        await wake(c);
        if (unlocked) idleLater(c);
      } catch { /* ignore */ }
    };
    doc.addEventListener("pointerdown", go, true); doc.addEventListener("keydown", go, true);
    return off;
  } catch { return () => {}; }
}
