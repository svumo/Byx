// The sound for lib/doneSound.js: a soft two-note chime (E5 then A5, about 350 ms) made with Web Audio, so there is no audio file and the app's CSP needs no change.
// One AudioContext, made only when sound is wanted: the setting is on, or the test button was pressed (never at load, never while the setting is off).
// Browsers keep audio silent until the page has had a click or a key: unlockAudio() waits for such a gesture and wakes the context. A chime is never queued on a silent context:
// playChime() plays only when the context is running right now and drops the chime otherwise, so nothing plays late, all at once, on the next click.
// With no AudioContext (node, an old webview) everything here does nothing. Every call is wrapped, so a sound can never break the page.

let ctx = null;
const Ctor = () => { try { return globalThis.AudioContext || globalThis.webkitAudioContext || null; } catch { return null; } };
function context() {
  if (ctx) return ctx;
  const C = Ctor(); if (!C) return null;
  ctx = new C(); return ctx;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Asks a suspended (or "interrupted", Safari) context to run. Resolves when it does, or after maxMs: a browser that has had no gesture keeps the promise pending, and we do not wait for it. */
async function wake(c, maxMs = 300) {
  if (!c || c.state === "running") return;
  try { const p = c.resume(); if (p && p.then) await Promise.race([p.catch(() => {}), sleep(maxMs)]); } catch { /* ignore */ }
}

/** Makes the context and wakes it. Call it from a click or key handler, so the browser counts it as a user action (turning the setting on, the test button). */
export function primeAudio() {
  try { const c = context(); if (!c) return false; wake(c); return true; } catch { return false; }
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
    return true;
  } catch { return false; }
}

/**
 * Listens on doc for pointerdown and keydown and, while wanted() is true (the setting is on), makes and wakes the AudioContext.
 * The listeners go away only once the context reports "running": a key the browser does not count as a user action (Shift or Ctrl alone) leaves them in place.
 */
export function unlockAudio(doc, wanted = () => true) {
  try {
    if (!doc || !doc.addEventListener || !Ctor()) return;
    const off = () => { doc.removeEventListener("pointerdown", go, true); doc.removeEventListener("keydown", go, true); };
    const go = async () => {
      try {
        if (!wanted()) return;
        const c = context(); if (!c) return;
        await wake(c);
        if (c.state === "running") off();
      } catch { /* ignore */ }
    };
    doc.addEventListener("pointerdown", go, true); doc.addEventListener("keydown", go, true);
  } catch { /* ignore */ }
}
