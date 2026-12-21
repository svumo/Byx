// "Done sound": an optional chime in the open Byx window when a chat stops working (running -> idle, needs_you or failed). Off by default, kept per device.
// Pure apart from the storage it is given (localStorage in the page); the chime itself is lib/chime.js. One shared instance for the page (app.js render()).
// Same family as lib/seen.js: it watches the terminal summaries ({ id, status }) and remembers each chat's last status in memory.
import { activityOf, liveStatus, SETTLE_MS } from "./activity.js";

const PREFS_KEY = "byx.v2.doneSound";
const CLAIM = "byx.v2.dingClaim:", VIEW = "byx.v2.dingView:";      // lock names (Web Locks); an older build also kept entries under these names in storage
const STOP = new Set(["idle", "needs_you", "failed"]);
/** What tells one finish of a chat from its next one, for the claim's name. Only fields that both v2_term_state and the full summary carry, so two tabs read the same value: when the ask or the failure was raised, else the turn count. */
const turnKey = (t) => String((t.status === "needs_you" ? t.needs && t.needs.at : t.status === "failed" ? t.failure && t.failure.at : 0) || t.turns || "");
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
 * createDoneSound({ storage, now, claimMaxMs, gapMs, settleMs, locks, wait, trace }) -> { path, prime(terms), viewing(ids), observe(terms, onScreenIds, viewing, { alsoViewed, canPlay }) -> Promise<ids[]>, nextDue() }
 *  settleMs: a chat whose background work was seen since its last finish plays only once it has stayed idle (or failed) that long, as the end note usually
 *  starts the next turn (lib/activity.js SETTLE_MS in the page; 0 plays at once). A finish with no background work, and a question (needs_you), play at once.
 *  prime(terms): note every chat's status and return nothing (used while the setting is off, so turning it on does not ding for older changes).
 *  observe(...): the ids of chats seen going running -> idle, needs_you or failed since the last call (a promise: the cross-tab checks below take a moment). The caller plays at most one chime for the whole list.
 *   A chat seen for the first time never counts. viewing = the page is visible and the window has focus: a chat on screen then stays quiet unless alsoViewed.
 *   Nothing is returned within gapMs of the last chime. A call that arrives while an earlier call's checks are still pending hands its finishes to that call (and returns []), so a finish that turns out to be quiet starts no gap.
 *   canPlay(): true when this tab can make a sound right now (lib/chime.js canPlayNow). A tab that cannot (no click on its page yet, so the browser keeps its audio silent) never takes the claim,
 *   so the tab that can play is not shut out by a tab that would drop the chime.
 *
 * Two tabs of one browser get the same change, and each must play it AT MOST ONCE across the tabs, whenever each hears of it. Both rules below are STATES kept by the browser's Web Locks (navigator.locks, in every
 * current browser and Desktop webview), never a time window, so how late a message reaches a tab, or how slowly a tab runs, changes nothing:
 *  - Shown: viewing(ids) is the chats this tab shows to someone who is looking at it (page visible, window focused); [] when nobody is. For each, the tab holds the lock
 *    "byx.v2.dingView:<tab>:<id>" for as long as that stays true (the browser drops it when the tab closes or crashes). A tab that is not looking at chat X stays quiet for X while another tab holds such a lock
 *    for X (it reads them with navigator.locks.query() when the finish arrives; alsoViewed ignores this). No heartbeat, no expiry: the lock is there exactly as long as the chat is shown.
 *  - Claimed: the first tab to take the lock "byx.v2.dingClaim:<id>:<status>:<turn>" (ifAvailable; <turn> is turnKey, so a claim left by a tab that missed the chat running again does not block the next finish)
 *    plays that finish, and HOLDS the lock until that chat runs again (it sees the chat running; or the chat is gone from the list, or claimMaxMs has passed as a safety, or the tab closes). The other tabs find it taken however late they get the same finish, and skip. Two tabs cannot both take a lock, so there is no tie.
 *  Without navigator.locks there is no coordination at all: every tab plays (a rare old browser with two tabs may chime twice; a timing based claim through storage cannot be made reliable). A locks error means it plays.
 *  The claim and shown entries that an older build wrote to storage are removed once, when the instance is made.
 *  trace(entry): optional; told what was decided and why ({ at, ev, ... }), for the browser test to print when two tabs disagree. path is "locks" or "none".
 */
export function createDoneSound({ storage = defaultStorage(), now = () => Date.now(), claimMaxMs = 3600000, gapMs = 1500, settleMs = 0, locks = defaultLocks(), trace = null, wait = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t && t.unref) t.unref(); }) } = {}) {
  const last = new Map(), holds = new Map(), shown = new Map(), me = Math.random().toString(36).slice(2, 8);
  const settling = new Map(), worked = new Set();      // settling: chat id -> when its finish may play; worked: chats whose background work was seen since their last finish
  const path = locks ? "locks" : "none";
  let lastDing = -Infinity, pending = null;      // pending: the finishes of the check that is running now
  const note = (ev, o) => { if (trace) { try { trace({ at: now(), tab: me, ev, ...o }); } catch { /* a trace must not break the sound */ } } };
  note("init", { path });
  /** let go of the claim this tab holds for chat id (any status), so its next finish can be claimed again */
  const letGo = (id) => { for (const [k, h] of [...holds]) if (h.id === id) { holds.delete(k); try { h.release(); } catch { /* ignore */ } } };
  const remember = (terms) => {
    const live = new Set();
    for (const t of terms || []) if (t && t.id != null) { const id = String(t.id), st = liveStatus(t); live.add(id); last.set(id, st); if (st === "running") letGo(id); }
    for (const id of [...last.keys()]) if (!live.has(id)) { last.delete(id); letGo(id); }
    for (const id of [...settling.keys()]) if (!live.has(id)) settling.delete(id);
    for (const id of [...worked]) if (!live.has(id)) worked.delete(id);
  };
  const keys = (prefix) => { const out = []; if (!storage || !storage.key || typeof storage.length !== "number") return out; for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(prefix)) out.push(k); } return out; };
  if (storage) { try { for (const k of [...keys(CLAIM), ...keys(VIEW)]) storage.removeItem(k); } catch { /* storage off: nothing to clean */ } }      // entries of older builds (the storage claim and the storage heartbeat are gone)
  /** Web Locks: { release } when this tab took the lock (it keeps it until release() or claimMaxMs), null when another tab holds it. Throws when locks do not work. */
  function lockClaim(k) {
    return new Promise((resolve, reject) => {
      let release; const gone = new Promise((r) => { release = r; }), h = { release: () => release(), expired: false };
      const expire = () => { h.expired = true; const held = holds.get(k); if (held && held.release === h.release) { holds.delete(k); note("expire", { id: held.id }); } };
      let p; try { p = locks.request(k, { ifAvailable: true }, (lock) => { if (!lock) { resolve(null); return undefined; } resolve(h); return Promise.race([gone, wait(claimMaxMs).then(expire)]); }); } catch (e) { reject(e); return; }
      if (p && p.catch) p.catch(reject);
    });
  }
  /** true when this instance may play the change. */
  async function claim(id, status, turn) {
    if (!locks) { note("claim", { id, status, path, won: true }); return true; }      // no Web Locks: no claim, every tab plays
    const k = CLAIM + id + ":" + status + ":" + turn, t = now();
    if (holds.has(k)) { note("claim", { id, status, path: "own", won: true }); return true; }      // this tab still holds it: the chat finished again here
    let h = null, err = "";
    try { h = await lockClaim(k); }
    catch (e) { err = String((e && e.message) || e); h = { release() {} }; }      // locks that fail: play
    if (h && !err) {
      if (last.get(id) === "running") h.release();      // the chat ran again while the lock was on its way: nothing is left to hold, and no later "running" would let it go
      else if (!h.expired) holds.set(k, { id, release: h.release });
    }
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
    prime(terms) { settling.clear(); worked.clear(); remember(terms); },
    /** ms until the next held finish has stayed stopped for settleMs (the page draws again then), or null when none waits. */
    nextDue() { let m = null; for (const due of settling.values()) { const d = Math.max(0, due - now()); if (m === null || d < m) m = d; } return m; },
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
        const id = String(t.id), prev = last.get(id), s = liveStatus(t);      // a chat whose sub-agents or background jobs still run is still running: no ding yet
        if (t.status !== "running" && activityOf(t)) worked.add(id);      // only work that outlives the main turn (a foreground sub-agent during the turn holds nothing)
        if (prev === "running" && STOP.has(s) && !settling.has(id)) settling.set(id, now() + (worked.has(id) && s !== "needs_you" ? settleMs : 0));
        if (!STOP.has(s)) { if (settling.delete(id)) worked.delete(id); continue; }      // it ran again (the next turn right after its last job) or stopped for good: nothing to play
        const due = settling.get(id); if (due === undefined || now() < due) continue;      // not stopped long enough yet (nextDue says when)
        settling.delete(id); worked.delete(id);
        const c = { id, status: t.status, turn: turnKey(t), alsoViewed: !!alsoViewed };
        if (!alsoViewed && viewing && screen.has(id)) looked.push(c);      // this tab shows it to someone: quiet here
        else found.push(c);
      }
      remember(terms);
      const gap = now() - lastDing < gapMs, ids = (l) => l.map((c) => c.id + ":" + c.status);
      if (!found.length || (gap && !pending)) { if (found.length || looked.length) note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), dropped: gap ? "gap" : "nothing to play" }); return []; }
      let able = false; try { able = !!canPlay(); } catch { able = false; }
      if (!able) { note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), canPlay: false }); return []; }      // this tab would drop the chime (audio not unlocked): it must not hold the claim away from the tab that can play
      // one check at a time: a call during it adds its finishes and leaves the chime to it, and the gap starts only when the check ends with something to play
      if (pending) { pending.push(...found); note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(found), looked: ids(looked), joined: true }); return []; }
      const queue = pending = [...found], out = [], started = now();
      try {
        while (queue.length) {
          const batch = queue.splice(0);
          const away = batch.every((f) => f.alsoViewed) ? new Set() : await shownElsewhere();
          const mineToPlay = batch.filter((f) => f.alsoViewed || !away.has(f.id)), elsewhere = batch.filter((f) => !f.alsoViewed && away.has(f.id));      // another tab of this browser shows it to someone: quiet here too
          note("observe", { viewing: !!viewing, alsoViewed: !!alsoViewed, found: ids(batch), looked: ids(looked), elsewhere: ids(elsewhere), canPlay: true });
          const won = await Promise.all(mineToPlay.map((f) => claim(f.id, f.status, f.turn)));
          out.push(...mineToPlay.filter((_, i) => won[i]).map((f) => f.id));
        }
      } finally { pending = null; }
      if (out.length) lastDing = started;
      return out;
    },
  };
}
