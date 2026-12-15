// "Done sound": an optional chime in the open Byx window when a chat stops working (running -> idle, needs_you or failed). Off by default, kept per device.
// Pure apart from the storage it is given (localStorage in the page); the chime itself is lib/chime.js. One shared instance for the page (app.js render()).
// Same family as lib/seen.js: it watches the terminal summaries ({ id, status }) and remembers each chat's last status in memory.

const PREFS_KEY = "byx.v2.doneSound";
const CLAIM = "byx.v2.dingClaim:";
const STOP = new Set(["idle", "needs_you", "failed"]);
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
 * createDoneSound({ storage, now, claimMs, gapMs }) -> { prime(terms), observe(terms, onScreenIds, viewing, { alsoViewed }) -> ids[] }
 *  prime(terms): note every chat's status and return nothing (used while the setting is off, so turning it on does not ding for older changes).
 *  observe(...): the ids of chats seen going running -> idle, needs_you or failed since the last call. The caller plays at most one chime for the whole list.
 *   A chat seen for the first time never counts. viewing = the page is visible and the window has focus: a chat on screen then stays quiet unless alsoViewed.
 *   Nothing is returned within gapMs of the last chime. Two tabs of one browser share storage: the first to claim a change (key "byx.v2.dingClaim:<id>:<status>") plays it,
 *   a claim younger than claimMs makes the other skip it. A storage error means it plays.
 */
export function createDoneSound({ storage = defaultStorage(), now = () => Date.now(), claimMs = 4000, gapMs = 1500 } = {}) {
  const last = new Map(), me = Math.random().toString(36).slice(2);
  let lastDing = -Infinity;
  const remember = (terms) => { const live = new Set(); for (const t of terms || []) if (t && t.id != null) { const id = String(t.id); live.add(id); last.set(id, t.status); } for (const id of [...last.keys()]) if (!live.has(id)) last.delete(id); };
  /** true when this instance may play the change: no fresh claim by another instance. Writes our claim and removes old ones. */
  function claim(id, status) {
    if (!storage) return true;
    try {
      const k = CLAIM + id + ":" + status, t = now(), cur = storage.getItem(k);
      if (cur) { const [ts, who] = String(cur).split(":"); if (who !== me && Number.isFinite(+ts) && t - +ts < claimMs) return false; }
      storage.setItem(k, t + ":" + me);
      if (storage.key && storage.removeItem && typeof storage.length === "number") {
        for (let i = storage.length - 1; i >= 0; i--) {
          const key = storage.key(i); if (!key || !key.startsWith(CLAIM) || key === k) continue;
          const ts = +String(storage.getItem(key) || "").split(":")[0];
          if (!Number.isFinite(ts) || t - ts > Math.max(60000, claimMs * 4)) storage.removeItem(key);
        }
      }
    } catch { /* storage off or full: play */ }
    return true;
  }
  return {
    prime(terms) { remember(terms); },
    observe(terms, onScreenIds, viewing, { alsoViewed = false } = {}) {
      const screen = new Set((onScreenIds || []).map(String)), found = [];
      for (const t of terms || []) {
        if (!t || t.id == null) continue;
        const id = String(t.id), prev = last.get(id);
        if (prev === "running" && STOP.has(t.status) && !(viewing && screen.has(id) && !alsoViewed)) found.push({ id, status: t.status });
      }
      remember(terms);
      if (!found.length || now() - lastDing < gapMs) return [];
      const ids = found.filter((f) => claim(f.id, f.status)).map((f) => f.id);
      if (ids.length) lastDing = now();
      return ids;
    },
  };
}
