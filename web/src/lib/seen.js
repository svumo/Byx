// "Ready to view": a chat that finished a turn while you were not looking at it. The sidebar row, the split-view tab and the page title say so
// until the chat is on screen (with the page visible). Kept per browser (localStorage), so a reload or another tab of the same browser still knows.
// Pure apart from the storage it is given; one shared instance (`seen`) for the page.
import { activityOf, liveStatus, SETTLE_MS } from "./activity.js";

const KEY = "byx.v2.seen";
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } }; };

/**
 * createSeen({ storage, now, settleMs }) -> { observe(terms, visibleIds, pageVisible, { keep, keepBase, complete }) -> changed, isReady(id), count(filter), nextDue() }
 *  terms: the terminal summaries ({ id, status, lastActiveAt, machine }); visibleIds: the chats on screen right now. machine: a Linked Server chat's Server id (none for a local chat).
 *  keep(id): true for a chat that is not in `terms` only because it cannot be asked now (a Linked Server that is offline, a list that has not arrived): its ready and seen state and
 *  last status are left as they were, not forgotten.
 *  keepBase(machine): true while that Server's baseline stays (without keepBase every baseline goes at the next clean-up).
 *  complete: every list has arrived, so the clean-up runs even when `terms` is empty (an empty list otherwise forgets nothing).
 *  count(filter): the ready chats, or only those whose id the filter accepts.
 * A Server's baseline is set the first time its chats are seen (now, or its newest activity when that is later, as its clock may be ahead): what it already had is not flagged.
 * settleMs: a chat seen going running -> idle/failed whose background work was seen since its last finish is ready only once it has stayed so that long
 * (lib/activity.js SETTLE_MS for the page; 0 at once); one with no background work is ready at once;
 * nextDue() says in how many ms the next one is due (null: none waits), so the page draws again then.
 * A chat becomes ready when it is seen going running -> idle/failed off screen, or, on first sight after a reload, when it was active after you last
 * viewed it (and after this browser first ran the app, so old chats are never flagged). It stops being ready when it is on screen or runs again.
 */
export function createSeen({ storage, now = () => Date.now(), settleMs = 0 } = {}) {
  const st = storage || memStore();
  let data = { base: 0, seen: {}, ready: [] };
  const bases = new Map();      // Linked Server id -> its baseline (a Map: a Server's id may be a word like "constructor")
  try {
    const d = JSON.parse(st.getItem(KEY) || "null");
    if (d && typeof d === "object") data = { base: +d.base || 0, seen: d.seen && typeof d.seen === "object" ? d.seen : {}, ready: Array.isArray(d.ready) ? d.ready : [] };
    if (d && d.bases && typeof d.bases === "object" && !Array.isArray(d.bases)) for (const [m, v] of Object.entries(d.bases)) if (Number.isFinite(v) && v > 0) bases.set(m, v);
  } catch { /* a broken value starts over */ }
  if (!data.base) data.base = now();
  const ready = new Set(data.ready.map(String)), last = new Map(), settling = new Map(), worked = new Set();      // settling: chat id -> when it may turn ready; worked: background work seen since its last finish
  let lastSave = 0;
  const save = (force) => { const t = now(); if (!force && t - lastSave < 5000) return; lastSave = t; try { st.setItem(KEY, JSON.stringify({ base: data.base, seen: data.seen, ready: [...ready], bases: Object.fromEntries(bases) })); } catch { /* storage full or off */ } };
  return {
    observe(terms, visibleIds, pageVisible, { keep, keepBase, complete = false } = {}) {
      const kept = (id) => typeof keep === "function" && !!keep(id);
      const vis = new Set(pageVisible ? visibleIds || [] : []), live = new Set(); let changed = false, seenMoved = false;
      let basesMoved = false;      // saved at once, but no change to draw
      const fresh = new Map();      // Servers seen for the first time -> their newest activity
      for (const t of terms || []) if (t && t.machine && !bases.has(t.machine)) fresh.set(t.machine, Math.max(fresh.get(t.machine) || 0, t.lastActiveAt || 0));
      for (const [m, newest] of fresh) { bases.set(m, Math.max(now(), newest)); basesMoved = true; }
      for (const t of terms || []) {
        if (!t || !t.id) continue;
        const id = String(t.id), s = liveStatus(t), prev = last.get(id); live.add(id);      // background work still running: not Ready yet
        if (t.status !== "running" && activityOf(t)) worked.add(id);      // only work that outlives the main turn (a foreground sub-agent during the turn holds nothing)
        if (prev === "running" && (s === "idle" || s === "failed") && !settling.has(id)) settling.set(id, now() + (worked.has(id) ? settleMs : 0));
        if (vis.has(id)) { if (settling.delete(id)) worked.delete(id); data.seen[id] = now(); seenMoved = true; if (ready.delete(id)) changed = true; }
        else if (s === "running" || s === "needs_you" || s === "starting") { if (settling.delete(id)) worked.delete(id); if (ready.delete(id)) changed = true; }      // ran again in the gap: no Ready flash
        else if ((s === "idle" || s === "failed") && !ready.has(id)) {
          const due = settling.get(id), finishedNow = due !== undefined && now() >= due;
          if (finishedNow) { settling.delete(id); worked.delete(id); }
          const whileAway = prev === undefined && (t.lastActiveAt || 0) > Math.max(data.base, bases.get(t.machine) || 0, data.seen[id] || 0) + 3000;
          if (finishedNow || whileAway) { ready.add(id); changed = true; }
        }
        if (s !== "idle" && s !== "failed" && settling.delete(id)) worked.delete(id);
        last.set(id, s);
      }
      if (complete || (terms && terms.length)) {
        const gone = (id) => !live.has(id) && !kept(id);
        for (const id of [...ready]) if (gone(id)) { ready.delete(id); changed = true; }
        for (const id of Object.keys(data.seen)) if (gone(id)) { delete data.seen[id]; seenMoved = true; }
        for (const id of [...last.keys()]) if (gone(id)) last.delete(id);      // linked again later: not read as running -> idle
        for (const id of [...settling.keys()]) if (gone(id)) settling.delete(id);
        for (const id of [...worked]) if (gone(id)) worked.delete(id);
        for (const m of [...bases.keys()]) if (!(typeof keepBase === "function" && keepBase(m))) { bases.delete(m); basesMoved = true; }
      }
      if (changed || basesMoved) save(true); else if (seenMoved) save(false);
      return changed;
    },
    isReady: (id) => ready.has(String(id)),
    nextDue() { let m = null; for (const due of settling.values()) { const d = Math.max(0, due - now()); if (m === null || d < m) m = d; } return m; },
    count: (filter) => (filter ? [...ready].filter((id) => filter(id)).length : ready.size),
  };
}

let ls = null; try { ls = typeof localStorage !== "undefined" ? localStorage : null; } catch { ls = null; }
export const seen = createSeen({ storage: ls || undefined, settleMs: SETTLE_MS });
