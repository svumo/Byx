// Two-press buttons (Stop, Remove, Take over) whose armed state outlives a redraw. Fleet and other screens rebuild their buttons on every update (the terminals
// list refreshes about once a second), so a button that kept "armed" in itself lost it between the first and the second press. The state lives here instead,
// keyed by what the button acts on (a terminal id, an orphan session's name), and a rebuilt button with the same key comes back armed for the time that is left.
// DOM-free, so it is unit-tested in node; components.js armedButton() draws it.

export const ARM_MS = 4000;

/** A set of armed keys, each disarming itself ms after it was armed. now is injectable for tests. */
export function createArms({ ms = ARM_MS, now = () => Date.now() } = {}) {
  const until = new Map();
  /** milliseconds this key stays armed (0 when it is not armed; an expired key is dropped) */
  const left = (key) => {
    const t = until.get(key); if (t == null) return 0;
    const l = t - now(); if (l > 0) return l;
    until.delete(key); return 0;
  };
  return {
    left,
    armed: (key) => left(key) > 0,
    arm(key) { until.set(key, now() + ms); return ms; },
    disarm(key) { until.delete(key); },
  };
}
