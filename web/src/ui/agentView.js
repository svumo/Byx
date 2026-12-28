// One sub-agent's conversation in the chat's own window, read only: a bar with the way back, the task it was given, then its transcript (v2_term_agent_*).
import { h } from "../lib/dom.js";
import { duration } from "../lib/group.js";
import { buildTimeline, upsertItems } from "../lib/termData.js";
import { STATE_WORD } from "../lib/agents.js";
import { createTermLog } from "./termChat.js";

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

/** media, fullCall: as the chat's own log takes them (fullCall(callId, agentId)). onBack(): back to the main chat. */
export function createAgentView({ media, fullCall, onBack }) {
  let agent = "", items = [], info = null, loaded = false, gone = false, task = "", partial = false, running = false, learn = false, timer = 0;
  // the state alone is a live region: the time counts on in its own part, so a screen reader is not told every second
  const nameEl = h("span", { class: "agbar-n" }), stateEl = h("span", { class: "agbar-s", role: "status" }), timeEl = h("span", { class: "agbar-d" }), title = h("div", { class: "agbar-t" }, nameEl, stateEl, timeEl);
  const back = h("button", { class: "btn btn--sm agback", type: "button", "aria-keyshortcuts": "Escape", onClick: onBack }, "Back to main chat");
  const need = h("div", { class: "agneed", role: "status", hidden: true }, h("span", null, "The main chat needs you"), h("button", { class: "btn btn--sm btn--primary", type: "button", onClick: onBack }, "Go to the question"));
  const taskEl = h("details", { class: "agtask", open: true, hidden: true }, h("summary", null, "Task"), h("div", { class: "agtask-b" }));
  const cut = h("p", { class: "agnote", hidden: true }, "Only the newest part is shown."), note = h("div", { class: "term-note agempty", role: "status", hidden: true });
  const log = createTermLog({ media, fullCall: (call) => fullCall(call, agent) });
  const el = h("div", { class: "tpane agview", role: "region", "aria-label": "Sub-agent", hidden: true }, h("div", { class: "agbar" }, title, back), need, taskEl, cut, log.el, note);
  const word = () => (!info ? "" : STATE_WORD[running ? "running" : info.state === "running" ? "stopped" : info.state] || "");
  function head() {
    const name = (info && info.name) || "…", end = running ? Date.now() : info && info.endedAt;
    const t = info && info.startedAt && end ? " " + duration(Math.max(0, end - info.startedAt)) : "";
    setText(nameEl, "Sub-agent: " + name); nameEl.title = name;
    setText(stateEl, word() ? " · " + word() : ""); setText(timeEl, word() ? t : "");
    if (running && !timer) timer = setInterval(() => { if (!el.isConnected || !running) { clearInterval(timer); timer = 0; return; } head(); }, 1000);
  }
  function draw() {
    head();
    taskEl.hidden = !task || gone; const body = taskEl.lastChild; if (body.textContent !== task) body.textContent = task;
    cut.hidden = !partial || gone;
    note.hidden = !(gone || !loaded); log.el.hidden = gone || !loaded;
    note.textContent = gone ? "This sub-agent can't be shown any more. Use Back to main chat." : "Loading…";
    if (loaded && !gone) log.sync(buildTimeline(items, { sidechain: true }), null, { live: running, learning: learn });
  }
  return {
    el, log, back,
    get info() { return info; },
    start(id) { agent = id; items = []; info = null; loaded = false; gone = false; task = ""; partial = false; running = false; log.reset(); draw(); },
    /** A v2_term_agent_snapshot or _items of the open agent. */
    message(m) {
      if (m.type === "v2_term_agent_snapshot") { items = m.items || []; task = m.task || ""; partial = !!m.partial || m.truncatedBefore > 0; loaded = true; gone = false; }
      else items = upsertItems(items, m.upserts);
      info = m.info || info;
      draw(); if (m.type === "v2_term_agent_snapshot") log.scrollEnd();
    },
    gone() { gone = true; draw(); },
    /** What the main chat knows: whether this agent still runs, whether the chat waits for the person, Learning. */
    update({ runs, needs, learning }) { need.hidden = !needs; if (runs !== running || learning !== learn) { running = runs; learn = learning; draw(); } },
  };
}
