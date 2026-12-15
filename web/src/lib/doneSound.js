// "Done sound": an optional chime in the open Byx window when a chat stops working (running -> idle, needs_you or failed). Off by default, kept per device.
// Pure apart from the storage it is given (localStorage in the page); the chime itself is lib/chime.js. One shared instance for the page (app.js render()).
// Same family as lib/seen.js: it watches the terminal summaries ({ id, status }) and remembers each chat's last status in memory.

const PREFS_KEY = "byx.v2.doneSound";
const CLAIM = "byx.v2.dingClaim:", VIEW = "byx.v2.dingView:";      // lock names (Web Locks); an older build also kept entries under these names in storage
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
 * createDoneSound({ storage, now, claimMaxMs, gapMs, locks, wait, trace }) -> { path, prime(terms), viewing(ids), observe(terms, onScreenIds, viewing, { alsoViewed, canPlay }) -> Promise<ids[]> }
 *  prime(terms): note every chat's status and return nothing (used while the setting is off, so turning it on does not ding for older changes).
 *  observe(...): the ids of chats seen going running -> idle, needs_you or failed since the last call (a promise: the cross-tab checks below take a moment). The caller plays at most one chime for the whole list.
 *   A chat seen for the first time never counts. viewing = the page is visible and the window has focus: a chat on screen then stays quiet unless alsoViewed.
 *   Nothing is returned within gapMs of the last chime.
 *   canPlay(): true when this tab can make a sound right now (lib/chime.js canPlayNow). A tab that cannot (no click on its page yet, so the browser keeps its audio silent) never takes the claim,
 *   so the tab that can play is not shut out by a tab that would drop the chime.
 *
 * Two tabs of one browser get the same change, and each must play it AT MOST ONCE across the tabs, whenever each hears of it. Both rules below are STATES kept by the browser's Web Locks (navigator.locks, in every
 * current browser and Desktop webview), never a time window, so how late a message reaches a tab, or how slowly a tab runs, changes nothing:
 *  - Shown: viewing(ids) is the chats this tab shows to someone who is looking at it (page visible, window focused); [] when nobody is. For each, the tab holds the lock
 *    "byx.v2.dingView:<tab>:<id>" for as long as that stays true (the browser drops it when the tab closes or crashes). A tab that is not looking at chat X stays quiet for X while another tab holds such a lock
 *    for X (it reads them with navigator.locks.query() when the finish arrives; alsoViewed ignores this). No heartbeat, no expiry: the lock is there exactly as long as the chat is shown.
 *  - Claimed: the first tab to take the lock "byx.v2.dingClaim:<id>:<status>" (ifAvailable) plays that finish, and HOLDS the lock until that chat runs again (it sees the chat running; or the chat is gone from the
 *    list, or claimMaxMs has passed as a safety, or the tab closes). The other tabs find it taken however late they get the same finish, and skip. Two tabs cannot both take a lock, so there is no tie.
 *  Without navigator.locks there is no coordination at all: every tab plays (a rare old browser with two tabs may chime twice; a timing based claim through storage cannot be made reliable). A locks error means it plays.
 *  The claim and shown entries that an older build wrote to storage are removed once, when the instance is made.
 *  trace(entry): optional; told what was decided and why ({ at, ev, ... }), for the browser test to print when two tabs disagree. path is "locks" or "none".
 */
export function createDoneSound({ storage = defaultStorage(), now = () => Date.now(), claimMaxMs = 3600000, gapMs = 1500, locks = defaultLocks(), trace = null, wait = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t && t.unref) t.unref(); }) } = {}) {
  const last = new Map(), holds = new Map(), shown = new Map(), me = Math.random().toString(36).slice(2, 8);
  const path = locks ? "locks" : "none";
  let lastDing = -Infinity;
  const note = (ev, o) => { if (trace) { try { trace({ at: now(), tab: me, ev, ...o }); } catch { /* a trace must not break the sound */ } } };
  note("init", { path });
  /** let go of the claim this tab holds for chat id (any status), so its next finish can be claimed again */
  const letGo = (id) => { for (const [k, h] of [...holds]) if (h.id === id) { holds.delete(k); try { h.release(); } catch { /* ignore */ } } };
  const remember = (terms) => {
    const live = new Set();
    for (const t of terms || []) if (t && t.id != null) { const id = String(t.id); live.add(id); last.set(id, t.status); if (t.status === "running") letGo(id); }
    for (const id of [...last.keys()]) if (!live.has(id)) { last.delete(id); letGo(id); }
  };
  const keys = (prefix) => { const out = []; if (!storage || !storage.key || typeof storage.length !== "number") return out; for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(prefix)) out.push(k); } return out; };
  if (storage) { try { for (const k of [...keys(CLAIM), ...keys(VIEW)]) storage.removeItem(k); } catch { /* storage off: nothing to clean */ } }      // entries of older builds (the storage claim and the storage heartbeat are gone)
  /** Web Locks: { release } when this tab took the lock (it keeps it until release() or claimMaxMs), null when another tab holds it. Throws when locks do not work. */
  function lockClaim(k) {
    return new Promise((resolve, reject) => {
      let release; const gone = new Promise((r) => { release = r; });
      let p; try { p = locks.request(k, { ifAvailable: true }, (lock) => { if (!lock) { resolve(null); return undefined; } resolve({ release }); return Promise.race([gone, wait(claimMaxMs)]); }); } catch (e) { reject(e); return; }
      if (p && p.catch) p.catch(reject);
    });
  }
  /** true when this instance may play the change. */
  async function claim(id, status) {
    if (!locks) { note("claim", { id, status, path, won: true }); return true; }      // no Web Locks: no claim, every tab plays
    const k = CLAIM + id + ":" + status, t = now();
    if (holds.has(k)) { note("claim", { id, status, path: "own", won: true }); return true; }      // this tab still holds it: the chat finished again here
    let h = null, err = "";
    try { h = await lockClaim(k); }
    catch (e) { err = String((e && e.message) || e); h = { release() {} }; }      // locks that fail: play
    if (h && !err) holds.set(k, { id, release: h.release });
    note("claim", { id, status, path, won: !!h, ms: now() - t, ...(err ? { error: err } : {}) });
    return !!h;
  }
  /** The ids another tab of this browser is showing to someone right now: the "dingView" locks that are held and are not this tab's. */
  async function shownElsewhere() {
    const out = new Set(); if (!locks || typeof locks.query !== "function") return out;
    try {
      const q = await locks.query();
      for (const l of (q && q.held) || []) {
        const n = l && l.name; if (typeof n !== "string" || !n.startsWith(VIEW)) continue;
        const rest = n.slice(VIEW.length), i = rest.indexOf(":");
        if (i > 0 && rest.slice(0, i) !== me) out.add(rest.slice(i + 1));
      }
    } catch { /* locks that cannot be listed: nobody is shown to be looking elsewhere */ }
    return out;
  }
  return {
    path,
    prime(terms) { remember(terms); },
    viewing(ids) {
      if (!locks) return;
      const want = new Set((ids || []).map(String));
      for (const [id, release] of [...shown]) if (!want.has(id)) { shown.delete(id); try { release(); } catch { /* ignore */ } note("view", { dropped: id }); }
      for (const id of want) {
        if (shown.has(id)) continue;
        let release; const gone = new Promise((r) => { release = r; });
        shown.set(id, release);
        try { const p = locks.request(VIEW + me + ":" + id, () => gone); if (p && p.catch) p.catch(() => {}); note("view", { shown: id }); } catch { shown.delete(id); }
      }
    },
    async observe(terms, onScreenIds, viewing, { alsoViewed = false, canPlay = () => true } = {}) {
      const screen = new Set((onScreenIds || []).map(String)), found = [], looked = [];
      for (const t of terms || []) {
        if (!t || t.id == null) continue;
        const id = String(t.id), prev = last.get(id);
        if (!(prev === "running" && STOP.has(t.status))) continue;
        const c = { id, status: t.status };
        if (!alsoViewed && viewing && screen.has(id)) looked.push(c);      // this tab shows it to someone: quiet here
        else found.push(c);
      }
      remember(terms);
      const gap = now() - lastDing < gapMs, ids = (l) => l.map((c) => c.id + ":" + c.status);
      if (!found.length || gap) { if (found.length || looked.length) note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), dropped: gap ? "gap" : "nothing to play" }); return []; }
      let able = false; try { able = !!canPlay(); } catch { able = false; }
      if (!able) { note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), canPlay: false }); return []; }      // this tab would drop the chime (audio not unlocked): it must not hold the claim away from the tab that can play
      const before = lastDing; lastDing = now();      // taken now, so a second call while the checks below are settling is dropped as inside the gap
      const away = alsoViewed ? new Set() : await shownElsewhere();
      const mineToPlay = found.filter((f) => !away.has(f.id)), elsewhere = found.filter((f) => away.has(f.id));      // another tab of this browser shows it to someone: quiet here too
      note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), elsewhere: ids(elsewhere), canPlay: true });
      const won = await Promise.all(mineToPlay.map((f) => claim(f.id, f.status)));
      const out = mineToPlay.filter((_, i) => won[i]).map((f) => f.id);
      if (!out.length) lastDing = before;
      return out;
    },
  };
}
