// Sub-agents by name on the page (pure, unit-tested in node): the words, which chips fit in the one row, and which agent each chat window shows.
// The list itself is the server's summary.work (src/terminals/bridge/agents.ts).

export const STATE_WORD = { running: "Running", finished: "Finished", failed: "Failed", stopped: "Stopped" };
export const SIDE_MAX = 3, LINKS_MAX = 3;

/** The sub-agents, jobs and monitors of a summary's work, each in its start order. */
export function splitWork(work) {
  const list = Array.isArray(work) ? work : [];
  return { agents: list.filter((w) => w.kind === "agent"), jobs: list.filter((w) => w.kind === "job"), monitors: list.filter((w) => w.kind === "monitor") };
}
export const jobsWord = (n) => n + " background job" + (n === 1 ? "" : "s");
export const monitorsWord = (n) => n + " monitor" + (n === 1 ? "" : "s");

/**
 * What fits in the one row beside "Main chat". widths: the agent chips in start order; room for them; moreWidth: the "+N more" chip; keep: the chip that must stay
 * (the open one, -1 for none); extras: the widths of the job and monitor chips, in that order.
 * -> { shown: the indexes of the agent chips shown, in order; extras: how many of the job and monitor chips stay, from the first }. Chips never change places.
 * Agent chips fold first. A row still too narrow folds the monitor chip, then the job chip. The open chip never folds: it shrinks (chat.css).
 */
export function fitChips(widths, room, moreWidth, keep = -1, extras = [], gap = 6) {
  const sum = (list) => list.reduce((n, w) => n + w + gap, 0);
  if (sum(widths) + sum(extras) <= room) return { shown: widths.map((_w, i) => i), extras: extras.length };
  let kept = extras.length, used = moreWidth + gap + (keep >= 0 ? widths[keep] + gap : 0) + sum(extras);
  while (kept && used > room) used -= extras[--kept] + gap;
  const shown = new Set(keep >= 0 ? [keep] : []);
  for (let i = 0; i < widths.length; i++) { if (i === keep) continue; if (used + widths[i] + gap > room) break; used += widths[i] + gap; shown.add(i); }
  return { shown: [...shown].sort((a, b) => a - b), extras: kept };
}

/** Which agent each chat window shows, kept for this browser tab. key: the chat's route id. */
const KEY = "byx.v2.agent.";
const store = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };
const mem = new Map();
export const agentMemory = {
  get(key) { try { const s = store(); if (s) return s.getItem(KEY + key) || ""; } catch { /* blocked */ } return mem.get(key) || ""; },
  set(key, agent) {
    if (agent) mem.set(key, agent); else mem.delete(key);
    try { const s = store(); if (s) { if (agent) s.setItem(KEY + key, agent); else s.removeItem(KEY + key); } } catch { /* blocked */ }
  },
};
export const agentQuery = (agent) => (agent ? "?agent=" + encodeURIComponent(agent) : "");
