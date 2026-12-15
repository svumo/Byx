// The sound for lib/doneSound.js: a soft two-note chime (E5 then A5, about 350 ms) made with Web Audio, so there is no audio file and the app's CSP needs no change.
// One AudioContext, made on first use. Browsers keep audio silent until the page has had a click or a key: unlockAudio() waits for the first one and wakes the context.
// With no AudioContext (node, an old webview) everything here does nothing. Every call is wrapped, so a sound can never break the page.

let ctx = null;
const Ctor = () => { try { return globalThis.AudioContext || globalThis.webkitAudioContext || null; } catch { return null; } };
function context() {
  if (ctx) return ctx;
  const C = Ctor(); if (!C) return null;
  ctx = new C(); return ctx;
}
function wake(c) { if (c && c.state === "suspended") { const p = c.resume(); if (p && p.catch) p.catch(() => {}); } }

/** Plays the chime once. Returns true when it was started. */
export function playChime() {
  try {
    const c = context(); if (!c) return false;
    wake(c);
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

/** Once: the first pointerdown or keydown on doc makes and wakes the AudioContext. */
export function unlockAudio(doc) {
  try {
    if (!doc || !doc.addEventListener || !Ctor()) return;
    const go = () => { try { wake(context()); } catch { /* ignore */ } doc.removeEventListener("pointerdown", go, true); doc.removeEventListener("keydown", go, true); };
    doc.addEventListener("pointerdown", go, true); doc.addEventListener("keydown", go, true);
  } catch { /* ignore */ }
}
