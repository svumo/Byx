// Sub-agents by name on the page (pure, unit-tested in node): the words, and which agent each chat window shows.
// The list itself is the server's summary.work (src/terminals/bridge/agents.ts).

export const STATE_WORD = { running: "Running", finished: "Finished", failed: "Failed", stopped: "Stopped" };
export const SIDE_MAX = 3;

/** The sub-agents, jobs and monitors of a summary's work, each in its start order. */
export function splitWork(work) {
  const list = Array.isArray(work) ? work : [];
  return { agents: list.filter((w) => w.kind === "agent"), jobs: list.filter((w) => w.kind === "job"), monitors: list.filter((w) => w.kind === "monitor") };
}
const count = (n, word) => (n ? n + " " + word + (n === 1 ? "" : "s") : "");
/** What runs, in few words: "3 sub-agents · 1 job". */
export const workWord = (w) => [count(w.agents.length, "sub-agent"), count(w.jobs.length, "job"), count(w.monitors.length, "monitor")].filter(Boolean).join(" · ");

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
