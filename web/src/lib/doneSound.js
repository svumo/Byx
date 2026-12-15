// "Done sound": an optional chime in the open Byx window when a chat stops working (running -> idle, needs_you or failed). Off by default, kept per device.
// Pure apart from the storage it is given (localStorage in the page); the chime itself is lib/chime.js. One shared instance for the page (app.js render()).
// Same family as lib/seen.js: it watches the terminal summaries ({ id, status }) and remembers each chat's last status in memory.

const PREFS_KEY = "byx.v2.doneSound";
const CLAIM = "byx.v2.dingClaim:";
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
 * createDoneSound({ storage, now, claimMs, gapMs, locks, settleMs, wait, pause }) -> { prime(terms), observe(terms, onScreenIds, viewing, { alsoViewed, canPlay }) -> Promise<ids[]> }
 *  prime(terms): note every chat's status and return nothing (used while the setting is off, so turning it on does not ding for older changes).
 *  observe(...): the ids of chats seen going running -> idle, needs_you or failed since the last call (a promise: the cross-tab claim below takes a moment). The caller plays at most one chime for the whole list.
 *   A chat seen for the first time never counts. viewing = the page is visible and the window has focus: a chat on screen then stays quiet unless alsoViewed.
 *   Nothing is returned within gapMs of the last chime.
 *   canPlay(): true when this tab can make a sound right now (lib/chime.js canPlayNow). A tab that cannot (no click on its page yet, so the browser keeps its audio silent) never takes the claim,
 *   so the tab that can play is not shut out by a tab that would drop the chime.
 *   The chat a tab is looking at is not played, but that tab still takes the claim, and a tab that would play waits settleMs first, so a second tab of the same browser does not chime for it.
 *  Two tabs of one browser get the same change at about the same moment, so exactly one of them must play it. The claim for a change (key "byx.v2.dingClaim:<id>:<status>"):
 *   - with the Web Locks API (navigator.locks): the first tab to take the lock for that key (ifAvailable) plays and holds it for claimMs; the others find it taken and skip. A tie cannot happen.
 *   - without it: write "<time>:<my id>", wait settleMs, read it back and play only if the stored id is still mine (two tabs that both read "no claim" both write, and the last write wins, so only one reads its own id back).
 *   A storage or locks error means it plays.
 */
export function createDoneSound({ storage = defaultStorage(), now = () => Date.now(), claimMs = 4000, gapMs = 1500, locks = defaultLocks(), settleMs = 100, wait = (ms) => new Promise((r) => setTimeout(r, ms)), pause = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve()) } = {}) {
  const last = new Map(), mine = new Map(), me = Math.random().toString(36).slice(2);
  let lastDing = -Infinity;
  const remember = (terms) => { const live = new Set(); for (const t of terms || []) if (t && t.id != null) { const id = String(t.id); live.add(id); last.set(id, t.status); } for (const id of [...last.keys()]) if (!live.has(id)) last.delete(id); };
  /** Web Locks: true when this tab took the lock (held for claimMs), false when another tab holds it. Throws when locks do not work. */
  function lockClaim(k) {
    return new Promise((resolve, reject) => {
      let p; try { p = locks.request(k, { ifAvailable: true }, (lock) => { if (!lock) { resolve(false); return undefined; } resolve(true); return wait(claimMs); }); } catch (e) { reject(e); return; }
      if (p && p.catch) p.catch(reject);
    });
  }
  /** Storage fallback: write the claim, wait, read it back; true only when the stored id is still ours. Removes old claims. */
  async function storageClaim(k) {
    const t = now(), cur = storage.getItem(k);
    if (cur) { const [ts, who] = String(cur).split(":"); if (who !== me && Number.isFinite(+ts) && t - +ts < claimMs) return false; }
    storage.setItem(k, t + ":" + me);
    if (storage.key && storage.removeItem && typeof storage.length === "number") {
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i); if (!key || !key.startsWith(CLAIM) || key === k) continue;
        const ts = +String(storage.getItem(key) || "").split(":")[0];
        if (!Number.isFinite(ts) || t - ts > Math.max(60000, claimMs * 4)) storage.removeItem(key);
      }
    }
    await wait(settleMs);
    return String(storage.getItem(k) || "").split(":")[1] === me;
  }
  /** true when this instance may play the change. */
  async function claim(id, status) {
    const k = CLAIM + id + ":" + status, t = now();
    if (mine.get(k) > t) return true;      // our own claim is still fresh: the same chat finished again in this tab
    let won = true;
    try { won = locks ? await lockClaim(k) : storage ? await storageClaim(k) : true; }
    catch { try { won = storage ? await storageClaim(k) : true; } catch { won = true; } }      // locks or storage off or full: try the other, else play
    if (won) mine.set(k, t + claimMs);
    for (const [key, until] of mine) if (until <= t) mine.delete(key);
    return won;
  }
  return {
    prime(terms) { remember(terms); },
    async observe(terms, onScreenIds, viewing, { alsoViewed = false, canPlay = () => true } = {}) {
      const screen = new Set((onScreenIds || []).map(String)), found = [], looked = [];
      for (const t of terms || []) {
        if (!t || t.id == null) continue;
        const id = String(t.id), prev = last.get(id);
        if (prev === "running" && STOP.has(t.status)) (viewing && screen.has(id) && !alsoViewed ? looked : found).push({ id, status: t.status });
      }
      remember(terms);
      for (const f of looked) claim(f.id, f.status).catch(() => {});      // the chat this tab shows: no chime here, but the claim is taken so no other tab of this browser chimes for it
      if (!found.length || now() - lastDing < gapMs) return [];
      let able = false; try { able = !!canPlay(); } catch { able = false; }
      if (!able) return [];      // this tab would drop the chime (audio not unlocked): it must not hold the claim away from the tab that can play
      const before = lastDing; lastDing = now();      // taken now, so a second call while the claim is settling is dropped as inside the gap
      await pause(settleMs);      // a tab that is looking at one of these chats takes its claim in this time
      const won = await Promise.all(found.map((f) => claim(f.id, f.status)));
      const ids = found.filter((_, i) => won[i]).map((f) => f.id);
      if (!ids.length) lastDing = before;
      return ids;
    },
  };
}
