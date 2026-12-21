// Byx Desktop's update notice, as the console sees it (spec: the update banner). The shell (desktop/src-tauri/src/update.rs) looks for a newer version by itself and
// remembers what it found; the console only asks it what it knows (shell.js updateStatus: local, no network request) and shows it: the ring on What's new, the banner
// at the top of What's new (ui/pages.js) and the switch in Settings › Updates (ui/settingsUpdates.js). Nothing here runs outside Byx Desktop: with no shell
// (a Server's browser console) nothing is asked and nothing rings.
//
// The ring is on while a newer version exists that the person has not looked at. "Looked at" is the last version they saw, kept in this browser (byx.v2.update.seen):
// opening What's new marks it, and so does a version that arrives while What's new is open and the window is visible. Looking stops the ring only; the banner stays until
// the version is installed. A later version rings again.
//
// Asking: on load, when the window gets the focus or shows again, and every 5 minutes (a hidden window skips: app.js's poll helper); every second while the shell is
// checking, asking the person, downloading or installing, so the progress moves.
export const SEEN_KEY = "byx.v2.update.seen";
export const SLOW_MS = 5 * 60 * 1000;
export const FAST_MS = 1000;
export const NOTES_MAX = 300;
const PHASES = ["idle", "checking", "asking", "downloading", "installing", "failed"];
const BUSY = ["checking", "asking", "downloading", "installing"];
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]{0,40})?$/;

/** True while the shell is working on an update (the window asks every second). @param {string} phase */
export const isBusy = (phase) => BUSY.includes(phase);

/**
 * What update_status answered, made safe to use: { auto, version, notes, phase, percent, error }. version is "" when nothing newer is known. null for anything that is not an object.
 * @param {any} raw
 */
export function cleanStatus(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const p = typeof raw.percent === "number" && Number.isFinite(raw.percent) ? Math.max(0, Math.min(100, Math.round(raw.percent))) : null;
  return {
    auto: typeof raw.auto === "boolean" ? raw.auto : true,
    version: typeof raw.version === "string" && VERSION.test(raw.version) ? raw.version : "",
    notes: text(raw.notes, NOTES_MAX),
    phase: PHASES.includes(raw.phase) ? raw.phase : "idle",
    percent: p,
    error: text(raw.error, NOTES_MAX),
  };
}

/**
 * shell: { has(), status(), install(), setAuto(on) } (shell.js). storage: localStorage. poll: app.js's helper (a hidden window skips). viewing(): What's new is open
 * and the window is visible. timers: { set, clear } (tests).
 * @param {{ shell: any, storage: any, poll?: (fn: () => unknown) => () => unknown, viewing?: () => boolean, timers?: { set: (fn: () => unknown, ms: number) => any, clear: (id: any) => void } }} o
 */
export function createUpdateNotice({ shell, storage, poll = (fn) => fn, viewing = () => false, timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) } }) {
  /** @type {ReturnType<typeof cleanStatus>} */
  let status = null;
  let seen = ""; try { seen = (storage && storage.getItem(SEEN_KEY)) || ""; } catch { /* no storage */ }
  let timer = null, started = false;
  const listeners = new Set();
  const sig = () => JSON.stringify([status, seen]);
  const emit = () => { for (const fn of [...listeners]) { try { fn(status); } catch { /* a listener's own trouble */ } } };
  const interval = () => (status && isBusy(status.phase) ? FAST_MS : SLOW_MS);
  function reschedule() {
    if (!started) return;
    if (timer !== null) timers.clear(timer);
    timer = timers.set(tick, interval());
  }
  const asked = poll(() => refresh());
  function tick() { return Promise.resolve(asked()).then(reschedule, reschedule); }
  function mark() { if (status && status.version && seen !== status.version) { seen = status.version; try { storage && storage.setItem(SEEN_KEY, seen); } catch { /* not kept: the ring is back after a reload */ } } }
  function apply(next) {
    const before = sig();
    status = next;
    if (viewing()) mark();
    if (sig() !== before) emit();
    reschedule();
  }
  async function refresh() {
    if (!shell.has()) return;
    let raw; try { raw = await shell.status(); } catch { return; }      // the shell did not answer: keep what is shown
    const next = cleanStatus(raw);
    if (next) apply(next);
  }
  function fail(message) {
    // the answer after a refusal says what is really going on; an idle or failed shell shows the refusal as the banner's sentence
    if (status && !isBusy(status.phase)) apply({ ...status, phase: "failed", error: String(message || "The update could not be started.").slice(0, NOTES_MAX) });
  }
  return {
    /** The last answer (cleaned), or null while none has come. */
    get: () => status,
    /** Is the ring on: a newer version that was not looked at. */
    ring: () => !!status && !!status.version && status.version !== seen,
    ringVersion: () => (status && status.version) || "",
    interval,
    refresh,
    /** Marks the version as looked at (the ring stops; the banner stays). */
    markSeen() { const before = sig(); mark(); if (sig() !== before) emit(); },
    /** The person is on What's new now: marks it, when the window is visible. */
    look() { if (viewing()) this.markSeen(); },
    /** fn(status) runs when the answer or the ring changed (not on the same answer again). Returns the way to stop listening. */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** "Download and install": the shell asks the person first. A refusal (nothing to install, one already running) shows as the banner's sentence. */
    async install() {
      if (!shell.has()) return;
      let err = "";
      try { await shell.install(); } catch (e) { err = (e && e.message) || String(e); }
      await refresh();
      if (err) fail(err);
    },
    /** The Settings switch: the saved value, or the shell's error (the caller puts the switch back). */
    async setAuto(on) {
      const saved = await shell.setAuto(!!on);
      if (status) { const before = sig(); status = { ...status, auto: saved === true }; if (sig() !== before) emit(); }
      return saved === true;
    },
    start() {
      if (started || !shell.has()) return;
      started = true;
      refresh();
      const again = () => asked();
      if (typeof globalThis.addEventListener === "function") globalThis.addEventListener("focus", again);
      if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") again(); });
      reschedule();
    },
    stop() { started = false; if (timer !== null) timers.clear(timer); timer = null; },
  };
}
