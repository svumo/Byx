// A live chat: header (title, project, usage, running pill, Stop), the message log, and the composer with its
// context chips (Plan|Agent, model, account with its usage meter, folder). Talks to the server over /ws only.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, meter, menu } from "../components.js";
import { createChatLog } from "./chat.js";
import { createComposer } from "./composer.js";
import { statusOf, sessionTitle, baseName, projectOf, accountColor, usageMap, chatAccount, duration } from "../lib/group.js";

export function createSessionView({ ws, bus, onTogglePanel }) {
  let curId = null, think = "", runSince = new Map(), wasRunning = new Map();
  const drafts = new Map(), notes = new Map(), flashes = new Map();   // notes: chat id -> attach_note by time; flashes: one-off messages for a chat that is not open yet
  const log = createChatLog({ onThink: (d) => { think = (think + d).slice(-12000); } });
  const composer = createComposer({
    placeholder: "Reply, or type / for commands",
    onFlash: (k, t) => log.note(k, t),
    onSend: ({ text, images, followUp }) => {
      if (!curId) return;
      ws.send({ type: "send", id: curId, message: text, images });
      if (followUp && text && !text.startsWith("/")) log.note("", "Queued · sends at the next pause");
      composer.clear(); drafts.delete(curId);
    },
  });
  const head = h("header", { class: "chat-head" });
  const termNote = h("div", { class: "term-note", hidden: true });
  const body = h("div", { class: "chat-body" }, log.el);
  const dock = h("div", { class: "dock" }, h("div", { class: "dock-in" }, composer.el));
  const el = h("section", { class: "chat", "aria-label": "Chat" }, head, body, termNote, dock);
  let runPillText = null;

  const modelMenu = (anchor) => {
    const id = curId;
    ws.send({ type: "models", id });
    const off = bus.on("models", (m) => {
      if (m.id !== id) return; off();
      const cur = (store0().sessions.find((s) => s.id === id) || {}).model;
      const items = (m.models || []).map((x) => ({ label: x.name || x.id, hint: x.provider === "zai" ? "Z.ai" : "", value: x, selected: (x.name || x.id) === cur }));
      if (!items.length) { log.note("err", "No models available for this chat"); return; }
      menu(anchor, items, (it) => ws.send({ type: "set_model", id, provider: it.value.provider, modelId: it.value.id }));
    });
  };
  let store0 = () => ({ sessions: [] });

  function usageBits(st) {
    const u = st.usage && st.usage.id === curId ? st.usage : null, bits = [];
    const five = u && u.section && (u.section.meters || []).filter((x) => x.label !== "MCP")[0];
    if (five) bits.push(h("span", { class: "hu", title: "Session limit (5h)" }, meter(five.percent), Math.round(five.percent) + "% · 5h"));
    if (u && u.ctx && u.ctx.percent != null) bits.push(h("span", { class: "hu", title: u.ctx.tokens ? Math.round(u.ctx.tokens / 1000) + "k of " + Math.round(u.ctx.window / 1000) + "k tokens" : "Context" }, meter(u.ctx.percent), Math.round(u.ctx.percent) + "% context"));
    return bits;
  }

  function drawHead(st, s) {
    clear(head);
    const proj = projectOf(s.cwd, st.projects), status = statusOf(s);
    const pill = status === "running" ? h("span", { class: "pill pill--running" }, h("span", { class: "dot dot--running" }), (runPillText = h("span", null, "Running")))
      : h("span", { class: "pill pill--idle" }, h("span", { class: "dot dot--" + (status === "stopped" ? "stopped" : "idle") }), status === "stopped" ? "Stopped" : "Idle");
    put(head,
      h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
      h("div", { class: "chat-title" }, h("b", null, sessionTitle(s)), h("div", { class: "chat-sub" },
        chip({ label: proj ? proj.name : baseName(s.cwd) || "Home", dot: proj ? "var(--proj)" : "var(--tx3)", title: s.cwd }), proj && proj.branch ? chip({ label: proj.branch, title: "Branch" }) : null,
        st.chatRuns[s.id] ? chip({ label: [st.chatRuns[s.id].name || "Workflow", " · Run ", String(st.chatRuns[s.id].runId).slice(-6)], dot: "var(--live)", title: "This chat started a workflow run. The run is logged in full under Workflows." }) : null)),
      h("span", { class: "grow" }), ...usageBits(st), pill,
      status === "running" ? h("button", { class: "btn", type: "button", onClick: () => ws.send({ type: "abort", id: curId }) }, icon("stop", 14), "Stop") : null,
      h("button", { class: "iconbtn", type: "button", "aria-label": "Toggle details panel", title: "Details panel", onClick: onTogglePanel }, icon("panel", 18)));
  }

  function drawChips(st, s) {
    const c = composer.chipsEl; clear(c);
    const own = chatAccount(st.chatAcc, s), u = usageMap(st)[own.acc];
    c.append(
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: s.mode === "plan" ? "plan" : "agent", onChange: (v) => ws.send({ type: "send", id: curId, message: "/" + v }) }),
      (() => { const b = chip({ label: [s.model || "Model", " ", icon("chevron", 12)], onClick: (e) => modelMenu(e.currentTarget), title: "Change model" }); return b; })(),
      chip({ label: [own.acc || "account", own.known ? null : h("span", { class: "mono" }, "?"), u ? meter(u.pct, { small: true }) : null, u ? h("span", { class: "mono" }, u.pct + "%") : null], dot: accountColor(own.acc),
        title: own.known ? "Account this chat was started on. Moving a chat to another account comes with the account-swap phase." : "This chat was not started from v2, so the account shown is the server's global one and may be wrong when several accounts run at once.", disabled: true }),
      chip({ label: baseName(s.cwd) || "Home", title: s.cwd, disabled: true, dot: "var(--proj)" }));
  }

  function tick() {
    if (!runPillText || !curId) return;
    const t = runSince.get(curId); runPillText.textContent = t ? "Running · " + duration(Date.now() - t) : "Running";
  }
  setInterval(tick, 1000);

  return {
    el, composer,
    bindStore(getState) { store0 = getState; },
    update(st) {
      const id = st.route.id;
      const s = st.sessions.find((x) => x.id === id);
      for (const x of st.sessions) { const was = wasRunning.get(x.id); if (x.running && !was) runSince.set(x.id, Date.now()); wasRunning.set(x.id, !!x.running); }
      if (id !== curId) {
        if (curId) drafts.set(curId, composer.getText());
        curId = id; log.reset(); think = ""; composer.setText(drafts.get(id) || "");
        if (id) { ws.send({ type: "open", id }); ws.send({ type: "usage", id }); }
      }
      if (!s) { clear(head); head.append(h("b", { class: "chat-title" }, id ? "This chat is not running" : "No chat open")); drawNone(id); return; }
      termNote.hidden = !s.term; body.hidden = !!s.term; dock.hidden = !!s.term;
      if (s.term) { clear(termNote); termNote.append(h("b", null, "This is a pi session running in a terminal on this computer."), h("p", null, "It is listed here, but it can only be used in its own terminal window.")); }
      drawHead(st, s); composer.setRunning(!!s.running); drawChips(st, s); tick();
    },
    handle(m) {
      if (m.id !== curId) return false;
      const r = log.handle(m);
      if (r && m.type === "snapshot") {                       // the snapshot clears the log: put the attach chips and one-off notes back
        for (const n of (notes.get(curId) || new Map()).values()) log.attachNote(n);
        for (const f of flashes.get(curId) || []) log.note(f.kind, f.text);
        flashes.delete(curId);
      }
      return r;
    },
    attachNote(m) {
      const id = String(m.chat); if (!notes.has(id)) notes.set(id, new Map());
      const key = String(m.at || m.text); if (m.cancelled) notes.get(id).delete(key); else notes.get(id).set(key, m);
      if (id === curId) log.attachNote(m);
    },
    flash(id, kind, text) { id = String(id); if (id === curId) { log.note(kind, text); return; } if (!flashes.has(id)) flashes.set(id, []); flashes.get(id).push({ kind, text }); },
    focus: () => composer.focus(),
  };

  function drawNone(id) {
    termNote.hidden = false; body.hidden = true; dock.hidden = true; clear(termNote);
    termNote.append(h("b", null, id ? "That chat is not running." : "Nothing open."), h("p", null, id ? "It may have been closed or the server restarted. Pick another chat from the sidebar, or start a new one." : "Pick a chat in the sidebar, or start a new one."), h("a", { class: "btn btn--primary", href: "#/new" }, "New session"));
  }
}
