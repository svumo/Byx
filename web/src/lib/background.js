// Background work a chat still has after its turn ended (Claude Code: a sub-agent, a background shell job, a Monitor). The server says it in the chat's summary as
// background: { agents, jobs, monitors } (src/terminals/bridge/status.ts), only while there is some. Pure and DOM-free; unit-tested in test/v2-fleet-lib.test.js.

/** How many pieces of background work a chat (or its summary) has; 0 for none, or for a server that does not say. */
export function backgroundTotal(t) {
  const b = t && t.background;
  return b ? (Number(b.agents) || 0) + (Number(b.jobs) || 0) + (Number(b.monitors) || 0) : 0;
}

const KINDS = [["agents", "sub-agent"], ["jobs", "background job"], ["monitors", "monitor"]];
/** "1 sub-agent", "2 background jobs", "1 sub-agent, 2 background jobs" (agents, jobs, monitors in that order); "" when there is none. */
export function backgroundText(t) {
  const b = t && t.background;
  if (!b) return "";
  return KINDS.map(([k, w]) => { const n = Number(b[k]) || 0; return n > 0 ? n + " " + w + (n === 1 ? "" : "s") : ""; }).filter(Boolean).join(", ");
}

/** The word a chat's status shows: "Running · 1 monitor" when it has background work, else "". */
export const runningText = (t) => { const x = backgroundText(t); return x ? "Running · " + x : ""; };
