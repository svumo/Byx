// "Done sound": an optional chime in the open Byx window when a chat stops working (running -> idle, needs_you or failed). Off by default, kept per device.
// Pure apart from the storage it is given (localStorage in the page); the chime itself is lib/chime.js. One shared instance for the page (app.js render()).
// Same family as lib/seen.js: it watches the terminal summaries ({ id, status }) and remembers each chat's last status in memory.

const PREFS_KEY = "byx.v2.doneSound";
const CLAIM = "byx.v2.dingClaim:", VIEW = "byx.v2.dingView:";
const STOP = new Set(["idle", "needs_you", "failed"]);
const defaultLocks = () => { try { return typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function" ? navigator.locks : null; } catch { return null; } };
const defaultStorage = () => { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch { return null; } };

/** { on, alsoViewed }: both off unless the stored value says true. A missing or broken value gives the defaults. */
export function readSoundPrefs(storage = defaultStorage()) {
  try {
    const d = JSON.parse((storage && storage.getItem(PREFS_KEY)) || "null");
    if (d && typeof d === "object" && !Array.isArray(d)) return { on: d.on === true, alsoViewed: d.alsoViewed === true };
  } catch { /* a broken value is the defaults */ }
  return { on: false, alsoViewed: false };
}
export function writeSoundPrefs(storage = defaultStorage(), p = {}) {
  try { if (storage) storage.setItem(PREFS_KEY, JSON.stringify({ on: p.on === true, alsoViewed: p.alsoViewed === true })); } catch { /* storage full or off */ }
}

/**
 * The prefs kept in memory, so the hot paths (every pointerdown, key and render in app.js) do not parse localStorage each time. The value is read once, changed by set(),
 * and read again when another tab writes the key (the "storage" event, which fires only in the other tabs). subscribe(fn) is told after every change.
 * @param {{ storage?: any, win?: any }} [o]
 */
export function createSoundPrefs({ storage = defaultStorage(), win = typeof window !== "undefined" ? window : null } = {}) {
  let cur = readSoundPrefs(storage);
  const subs = new Set();
  const tell = () => { for (const f of [...subs]) { try { f(cur); } catch { /* a listener must not break the others */ } } };
  if (win && win.addEventListener) win.addEventListener("storage", (e) => { if (!e || e.key === null || e.key === PREFS_KEY) { cur = readSoundPrefs(storage); tell(); } });
  return {
    get: () => cur,
    set(patch) { cur = { on: (patch.on === undefined ? cur.on : patch.on) === true, alsoViewed: (patch.alsoViewed === undefined ? cur.alsoViewed : patch.alsoViewed) === true }; writeSoundPrefs(storage, cur); tell(); return cur; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}
let shared = null;
/** The page's one prefs object (app.js and Settings share it). */
export const sharedSoundPrefs = () => shared || (shared = createSoundPrefs());

/**
 * createDoneSound({ storage, now, claimMs, gapMs, locks, settleMs, wait, trace }) -> { path, prime(terms), viewing(ids), observe(terms, onScreenIds, viewing, { alsoViewed, canPlay }) -> Promise<ids[]> }
 *  prime(terms): note every chat's status and return nothing (used while the setting is off, so turning it on does not ding for older changes).
 *  observe(...): the ids of chats seen going running -> idle, needs_you or failed since the last call (a promise: the cross-tab claim below takes a moment). The caller plays at most one chime for the whole list.
 *   A chat seen for the first time never counts. viewing = the page is visible and the window has focus: a chat on screen then stays quiet unless alsoViewed.
 *   Nothing is returned within gapMs of the last chime.
 *   canPlay(): true when this tab can make a sound right now (lib/chime.js canPlayNow). A tab that cannot (no click on its page yet, so the browser keeps its audio silent) never takes the claim,
 *   so the tab that can play is not shut out by a tab that would drop the chime.
 *  viewing(ids): the chats this tab shows to someone who is looking at it (page visible, window focused); [] when nobody is. It is a STATE every tab of the browser can read (a heartbeat entry
 *   "byx.v2.dingView:<tab>" in storage, valid for viewTtlMs and written again every few seconds), not an event, so no timing is involved: a tab that is not looking at chat X stays quiet for X while another
 *   tab of the browser is (alsoViewed ignores this). The old way (the showing tab took a claim and the playing tab waited 100 ms for it) lost the race on a slow machine.
 *  Two tabs of one browser get the same change at about the same moment, so exactly one of them must play it. The claim for a change (key "byx.v2.dingClaim:<id>:<status>"):
 *   - with the Web Locks API (navigator.locks): the first tab to take the lock for that key (ifAvailable) plays and holds it for claimMs; the others find it taken and skip. A tie cannot happen.
 *   - without it: each tab writes its own entry "<key>#<tab>" = its time, waits settleMs, and plays only if no other fresh entry ranks before its own (earlier time, then smaller tab id). Every tab that
 *     sees the same entries picks the same winner, and a tab that comes later sees the earlier entry at once. (One shared entry that the last writer wins let both tabs play when a write took longer than the wait to reach the other tab.)
 *   A storage or locks error means it plays.
 *  trace(entry): optional; told what was decided and why ({ at, ev, ... }), for the browser test to print when two tabs disagree. path is "locks", "storage" or "none".
 */
export function createDoneSound({ storage = defaultStorage(), now = () => Date.now(), claimMs = 4000, gapMs = 1500, locks = defaultLocks(), settleMs = 300, viewTtlMs = 10000, viewRefreshMs = 2500, trace = null, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const last = new Map(), mine = new Map(), me = Math.random().toString(36).slice(2, 8);
  const path = locks ? "locks" : storage ? "storage" : "none";
  let lastDing = -Infinity, viewSig = "", viewWrote = -Infinity;
  const note = (ev, o) => { if (trace) { try { trace({ at: now(), tab: me, ev, ...o }); } catch { /* a trace must not break the sound */ } } };
  note("init", { path });
  const remember = (terms) => { const live = new Set(); for (const t of terms || []) if (t && t.id != null) { const id = String(t.id); live.add(id); last.set(id, t.status); } for (const id of [...last.keys()]) if (!live.has(id)) last.delete(id); };
  const keys = (prefix) => { const out = []; if (!storage || !storage.key || typeof storage.length !== "number") return out; for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(prefix)) out.push(k); } return out; };
  /** Web Locks: true when this tab took the lock (held for claimMs), false when another tab holds it. Throws when locks do not work. */
  function lockClaim(k) {
    return new Promise((resolve, reject) => {
      let p; try { p = locks.request(k, { ifAvailable: true }, (lock) => { if (!lock) { resolve(false); return undefined; } resolve(true); return wait(claimMs); }); } catch (e) { reject(e); return; }
      if (p && p.catch) p.catch(reject);
    });
  }
  /** Storage fallback: write this tab's own entry, wait, and win only when no other fresh entry ranks before it. Removes old claims. */
  async function storageClaim(k) {
    const t = now(), entry = k + "#" + me;
    const ahead = () => { const n = now(), out = []; for (const key of keys(k + "#")) { if (key === entry) continue; const ts = parseFloat(storage.getItem(key)); if (Number.isFinite(ts) && n - ts < claimMs && (ts < t || (ts === t && key.slice(k.length + 1) < me))) out.push(key); } return out; };
    if (ahead().length) return false;      // another tab claimed it earlier (or at the same time with a smaller id)
    storage.setItem(entry, String(t));
    for (const key of keys(CLAIM)) { if (key.startsWith(k + "#")) continue; const ts = parseFloat(storage.getItem(key)); if (!Number.isFinite(ts) || t - ts > Math.max(60000, claimMs * 4)) storage.removeItem(key); }
    await wait(settleMs);
    return !ahead().length;
  }
  /** true when this instance may play the change. */
  async function claim(id, status) {
    const k = CLAIM + id + ":" + status, t = now();
    if (mine.get(k) > t) { note("claim", { id, status, path: "own", won: true }); return true; }      // our own claim is still fresh: the same chat finished again in this tab
    let won = true, how = path, err = "";
    try { won = locks ? await lockClaim(k) : storage ? await storageClaim(k) : true; }
    catch (e) { err = String((e && e.message) || e); how = "storage"; try { won = storage ? await storageClaim(k) : true; } catch { won = true; } }      // locks or storage off or full: try the other, else play
    if (won) mine.set(k, t + claimMs);
    for (const [key, until] of mine) if (until <= t) mine.delete(key);
    note("claim", { id, status, path: how, won, ms: now() - t, ...(err ? { error: err } : {}) });
    return won;
  }
  /** The ids another tab of this browser is showing to someone right now (see viewing()). */
  function shownElsewhere() {
    const out = new Set(); if (!storage) return out;
    try {
      const n = now();
      for (const key of keys(VIEW)) {
        if (key === VIEW + me) continue;
        let d = null; try { d = JSON.parse(storage.getItem(key) || "null"); } catch { /* broken entry */ }
        const age = d && Number.isFinite(d.t) ? n - d.t : Infinity;
        if (age > 60000) { try { storage.removeItem(key); } catch { /* ignore */ } continue; }
        if (age < viewTtlMs && Array.isArray(d.ids)) for (const id of d.ids) out.add(String(id));
      }
    } catch { /* storage off: nobody is shown to be looking elsewhere */ }
    return out;
  }
  return {
    path,
    prime(terms) { remember(terms); },
    viewing(ids) {
      const list = [...new Set((ids || []).map(String))].sort(), sig = list.join("\n"), t = now();
      if (!sig && !viewSig) return;
      if (sig === viewSig && t - viewWrote < viewRefreshMs) return;
      viewSig = sig; viewWrote = t;
      try { if (!storage) return; if (!list.length) storage.removeItem(VIEW + me); else storage.setItem(VIEW + me, JSON.stringify({ t, ids: list })); note("view", { ids: list }); } catch { /* storage off or full */ }
    },
    async observe(terms, onScreenIds, viewing, { alsoViewed = false, canPlay = () => true } = {}) {
      const screen = new Set((onScreenIds || []).map(String)), found = [], looked = [], elsewhere = [];
      let away = null;
      for (const t of terms || []) {
        if (!t || t.id == null) continue;
        const id = String(t.id), prev = last.get(id);
        if (!(prev === "running" && STOP.has(t.status))) continue;
        const c = { id, status: t.status };
        if (!alsoViewed && viewing && screen.has(id)) looked.push(c);      // this tab shows it to someone: quiet here
        else if (!alsoViewed && (away || (away = shownElsewhere())).has(id)) elsewhere.push(c);      // another tab of this browser does: quiet here too
        else found.push(c);
      }
      remember(terms);
      const gap = now() - lastDing < gapMs, ids = (l) => l.map((c) => c.id + ":" + c.status);
      if (!found.length || gap) { if (found.length || looked.length || elsewhere.length) note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), elsewhere: ids(elsewhere), dropped: gap ? "gap" : "nothing to play" }); return []; }
      let able = false; try { able = !!canPlay(); } catch { able = false; }
      note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), elsewhere: ids(elsewhere), canPlay: able });
      if (!able) return [];      // this tab would drop the chime (audio not unlocked): it must not hold the claim away from the tab that can play
      const before = lastDing; lastDing = now();      // taken now, so a second call while the claim is settling is dropped as inside the gap
      const won = await Promise.all(found.map((f) => claim(f.id, f.status)));
      const out = found.filter((_, i) => won[i]).map((f) => f.id);
      if (!out.length) lastDing = before;
      return out;
    },
  };
}
