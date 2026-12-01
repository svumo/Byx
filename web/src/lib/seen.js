// "Ready to view": a chat that finished a turn while you were not looking at it. The sidebar row, the split-view tab and the page title say so
// until the chat is on screen (with the page visible). Kept per browser (localStorage), so a reload or another tab of the same browser still knows.
// Pure apart from the storage it is given; one shared instance (`seen`) for the page.

const KEY = "byx.v2.seen";
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } }; };

/**
 * createSeen({ storage, now }) -> { observe(terms, visibleIds, pageVisible, { keep }) -> changed, isReady(id), count() }
 *  terms: the terminal summaries ({ id, status, lastActiveAt }); visibleIds: the chats on screen right now.
 *  keep(id): true for a chat that is not in `terms` only because it cannot be asked now (a Linked Server that is offline): its ready and seen state is left as it was, not forgotten.
 * A chat becomes ready when it is seen going running -> idle/failed off screen, or, on first sight after a reload, when it was active after you last
 * viewed it (and after this browser first ran the app, so old chats are never flagged). It stops being ready when it is on screen or runs again.
 */
export function createSeen({ storage, now = () => Date.now() } = {}) {
  const st = storage || memStore();
  let data = { base: 0, seen: {}, ready: [] };
  try { const d = JSON.parse(st.getItem(KEY) || "null"); if (d && typeof d === "object") data = { base: +d.base || 0, seen: d.seen && typeof d.seen === "object" ? d.seen : {}, ready: Array.isArray(d.ready) ? d.ready : [] }; } catch { /* a broken value starts over */ }
  if (!data.base) data.base = now();
  const ready = new Set(data.ready.map(String)), last = new Map();
  let lastSave = 0;
  const save = (force) => { const t = now(); if (!force && t - lastSave < 5000) return; lastSave = t; try { st.setItem(KEY, JSON.stringify({ base: data.base, seen: data.seen, ready: [...ready] })); } catch { /* storage full or off */ } };
  return {
    observe(terms, visibleIds, pageVisible, { keep } = {}) {
      const kept = (id) => typeof keep === "function" && !!keep(id);
      const vis = new Set(pageVisible ? visibleIds || [] : []), live = new Set(); let changed = false, seenMoved = false;
      for (const t of terms || []) {
        if (!t || !t.id) continue;
        const id = String(t.id), s = t.status, prev = last.get(id); live.add(id);
        if (vis.has(id)) { data.seen[id] = now(); seenMoved = true; if (ready.delete(id)) changed = true; }
        else if (s === "running" || s === "needs_you" || s === "starting") { if (ready.delete(id)) changed = true; }
        else if ((s === "idle" || s === "failed") && !ready.has(id)) {
          const finishedNow = prev === "running";
          const whileAway = prev === undefined && (t.lastActiveAt || 0) > Math.max(data.base, data.seen[id] || 0) + 3000;
          if (finishedNow || whileAway) { ready.add(id); changed = true; }
        }
        last.set(id, s);
      }
      if (terms && terms.length) for (const id of [...ready]) if (!live.has(id) && !kept(id)) { ready.delete(id); changed = true; }
      if (terms && terms.length) for (const id of Object.keys(data.seen)) if (!live.has(id) && !kept(id)) { delete data.seen[id]; seenMoved = true; }
      if (changed) save(true); else if (seenMoved) save(false);
      return changed;
    },
    isReady: (id) => ready.has(String(id)),
    count: () => ready.size,
  };
}

let ls = null; try { ls = typeof localStorage !== "undefined" ? localStorage : null; } catch { ls = null; }
export const seen = createSeen({ storage: ls || undefined });
