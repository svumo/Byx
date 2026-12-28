"use strict";
// BYX_FAKE_AGENTS=1 (test/fixtures/v2-term/fake-server.js): one chat (t90) with 7 running sub-agents (one nested, one started by a script), one that failed, and 1 background job.
// BYX_FAKE_AGENTS_MONITOR=1 adds a monitor. Every name is made up.
const NAMES = ["Search the cart code", "Read the failing test", "Check the price rounding", "Look for hidden items", "Review the coupon rules", "Run the checkout tests", "Write the release note"];

function create(now) {
  const at = (s) => now - 180000 + s * 1000;
  const call = (id, name, input, status, out) => ({ type: "tool_use", id, name, input, label: "", status, result: out == null ? null : { text: out, isError: status === "error" }, startedAt: at(1), ...(status === "running" ? {} : { endedAt: at(9) }) });
  const msg = (id, role, blocks, s) => ({ type: "message", id, role, at: at(s), blocks });
  const agents = NAMES.map((name, i) => ({ id: "a" + (i + 1), use: "ag" + (i + 1), kind: "agent", name, state: "running", startedAt: at(2 + i), step: i === 6 ? "ag-script" : "ag" + (i + 1), canOpen: true, ...(i === 5 ? { parent: "a2" } : {}) }));
  const job = { id: "b1", use: "ag-job", kind: "job", name: "npm run watch", state: "running", startedAt: at(1), step: "ag-job", canOpen: false };
  const failed = { id: "a8", use: "ag8", kind: "agent", name: "Measure the page load", state: "failed", startedAt: at(1), endedAt: at(30), step: "ag8", canOpen: true };
  const monitors = process.env.BYX_FAKE_AGENTS_MONITOR === "1" ? [{ id: "m1", use: "ag-mon", kind: "monitor", name: "Watch the build log", state: "running", startedAt: at(1), step: "ag-mon", canOpen: false }] : [];
  const all = [...agents, job, ...monitors, failed];
  const work = [...agents, job, ...monitors].sort((a, b) => a.startedAt - b.startedAt);
  const call_ = (a) => call(a.use, "Agent", { description: a.name, run_in_background: true }, a.state === "failed" ? "error" : "done", a.state === "failed" ? "The sub-agent failed." : "Started in the background.");
  const chat = { id: "t90", name: "Sub-agents", cwd: "C:\\Users\\you\\byx", project: "byx", account: "default", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "idle", needs: null, failure: null, live: true, pid: 4190, turns: 1, sid: "agents", title: "Fix the cart total (sub-agents)", createdAt: at(0), lastActiveAt: now,
    activity: { subagents: 7, background: 1, monitors: monitors.length }, work,
    items: [msg("ap1", "user", [{ type: "text", text: "The cart total counts hidden items. Look into it with a few sub-agents." }], 0),
      msg("ap2", "assistant", [{ type: "text", text: "Starting sub-agents, and a watcher in the background." }, ...[...agents.slice(0, 6), failed].map(call_), call("ag-job", "Bash", { command: "npm run watch", run_in_background: true }, "done", "Running in the background.")], 1),
      msg("ap3", "assistant", [{ ...call("ag-script", "REPL", { code: "await tools.Agent({})", description: "Start the writer from a script" }, "done", "ok"), script: { state: "ended" } }], 3)] };

  const lines = new Map();      // agent id -> its items
  const itemsOf = (a) => {
    if (!lines.has(a.id)) lines.set(a.id, [msg(a.id + "-1", "assistant", [{ type: "text", text: "I'll start with \"" + a.name + "\"." }, call(a.id + "-r", "Read", { file_path: "web/src/cart.js" }, "done", "export const total = (items) => items.length;")], 5),
      msg(a.id + "-2", "assistant", [{ type: "text", text: a.state === "failed" ? "The page did not load." : "The total is summed per line. Checking the hidden ones next." }], 8)]);
    return lines.get(a.id);
  };
  const info = (a) => ({ name: a.name, state: a.state, startedAt: a.startedAt, ...(a.endedAt ? { endedAt: a.endedAt } : {}) });
  const viewers = new Map();      // "socket" -> Map(agent id -> timer)
  const stop = (c, id) => { const m = viewers.get(c); if (m && m.has(id)) { clearInterval(m.get(id)); m.delete(id); } };

  return {
    chat,
    list: () => all.map((a) => ({ ...a, ...(a.kind === "agent" && a.state === "running" ? { now: "Read: web/src/cart.js" } : {}) })),
    /** The v2_term_agent_* messages; out(o) answers. */
    ws(c, m, out) {
      stop(c, m.agent);
      if (m.type === "v2_term_agent_close") return;
      const a = all.find((x) => x.id === m.agent && x.kind === "agent");
      if (m.id !== chat.id || !a) return out({ type: "v2_term_error", id: m.id, op: "agent_open", error: "no such sub-agent", code: "no_such_agent" });
      out({ type: "v2_term_agent_snapshot", id: m.id, agent: a.id, items: itemsOf(a), truncatedBefore: 0, partial: false, task: "Task: " + a.name + ". Report what you find.", info: info(a) });
      if (a.state !== "running") return;
      let n = 0;
      const timer = setInterval(() => {      // a new line while it is read, a few of them
        if (c.readyState !== 1 || ++n > 5) return stop(c, a.id);
        const item = msg(a.id + "-live" + itemsOf(a).length, "assistant", [{ type: "text", text: "Still working, step " + itemsOf(a).length + "." }], 180);
        itemsOf(a).push(item);
        c.send(JSON.stringify({ type: "v2_term_agent_items", id: m.id, agent: a.id, upserts: [item], info: info(a) }));
      }, 3000);
      timer.unref();
      if (!viewers.has(c)) viewers.set(c, new Map());
      viewers.get(c).set(a.id, timer);
    },
  };
}
module.exports = { create };
