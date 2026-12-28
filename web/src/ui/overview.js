// The details panel's Overview tab (was Context and Process): the chip row (status, kind · model, account, mode), the folder with Copy and its uptime, the context
// card (a meter, or the red "Context is full" card with Carry on in a new chat and Compact now), the rate-limit windows the chat's own transcript reports (Codex) as tiles, one cost line that folds open into
// the token breakdown, "Running now", the project chips, "Attach to this chat" (filled chips for what is attached, with remove, and a dashed chip per kind that
// opens the Attach sheet), and the process card with Stop chat (two presses). The words and numbers come from lib/detailsView.js (pure, tested).
// One instance per panel or split window: the panel rebuilds the tab about once a second, so what must survive a redraw (the open breakdown, an armed Stop, a
// message under a button) lives here, not in the elements.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { sessionProject, accountColor } from "../lib/group.js";
import { projColor } from "../lib/projColor.js";
import { resolveView, chatAliases, extraKinds, TYPE_ONE } from "../lib/ticks.js";
import { accountKind, toolFull } from "../lib/accounts.js";
import { attachOffered, upFor } from "../lib/termPanel.js";
import { onLists } from "../lib/modelList.js";
import { usageView } from "../lib/termSpend.js";
import { pill, armedButton } from "../components.js";
import { gateCtx } from "../lib/features.js";
import { terminalAction, forgetSynced, setAttach } from "../lib/data.js";
import { transportMode } from "../lib/transport.js";
import { contextCard, limitTiles, runningNow, overviewChips } from "../lib/detailsView.js";
import { openAgentList } from "./agentRow.js";
import { agentQuery } from "../lib/agents.js";
import { localNet } from "../lib/net.js";

const KIND_LABEL = { skill: "Skill", memory: "Memory" };
const heading = (text, extra) => h("div", { class: "ov-h" }, h("span", null, text), extra || null);
// a row with a third part is a button: "Sub-agents" opens the list of them
const rowsCard = (rows) => h("div", { class: "ov-list" }, ...rows.map(([k, v, press]) => h(press ? "button" : "div", { class: "ov-li" + (press ? " ov-press" : ""), ...(press ? { type: "button", "aria-haspopup": "dialog", onClick: (e) => press(e.currentTarget) } : {}) }, h("span", { class: "ov-k" }, k), h("span", { class: "ov-v" }, v))));
const bar = (pct, tone) => h("div", { class: "ov-bar" + (tone ? " ov-bar--" + tone : ""), role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) }, h("i", { style: { width: Math.max(0, Math.min(100, pct)) + "%" } }));

/**
 * opts: openAttach(session, type), refreshAttach() after a remove, actions (lib/panelActions.js: compact, carryOn, copy; none on a Linked Server's panel),
 * net (lib/net.js: a chat on a Linked Server is stopped there), web (the live browser, for the process card's Browser row).
 */
export function createOverview({ openAttach, refreshAttach = () => {}, actions = null, net = null, web = null, onChange = () => {}, onAgent = (hash) => { location.hash = hash; } } = {}) {      // onAgent(hash): a sub-agent was picked in the list; the page goes there with its chat in sight
  let costOpen = false, stopFor = "", stopArmed = 0, note = { id: "", text: "", err: false };
  const busy = {};          // chat id -> "carry" | "compact" while that chat's button waits (another chat in this window is not held up by it)
  onLists(() => onChange());      // a model list arrived: the chip row names the model from it
  const say = (id, text, err = false) => { note = { id, text, err }; onChange(); };

  function chipRow(session) {
    return h("div", { class: "ov-chips" }, ...overviewChips(session, (net && net.remote && net.origin) || "").map((c) => {
      if (c.key === "status") return pill(c.kind, c.text);
      if (c.key === "account") return h("span", { class: "ovc" }, h("i", { class: "ovc-dot", style: { background: accountColor(c.text) } }), c.text);
      return h("span", { class: "ovc" + (c.tone ? " ovc--" + c.tone : "") }, c.text);
    }));
  }
  function pathRow(session) {
    const alive = session.alive !== false;
    return h("div", { class: "ov-path" }, h("span", { class: "ov-path-t mono", title: session.cwd || null }, session.cwd || "Home"),
      actions && session.cwd ? h("button", { type: "button", class: "iconbtn ov-copy", "aria-label": "Copy path", title: "Copy path", onClick: async () => { const r = await actions.copy(session.cwd); say(session.id, r.ok ? "Path copied." : r.error, !r.ok); } }, icon("copy", 14)) : null,
      alive && session.started ? h("span", { class: "ov-up" }, "up " + upFor(Date.now() - session.started)) : null);
  }
  function contextBlock(session, v) {
    if (v.state === "loading") return h("div", { class: "empty-note" }, "Loading this chat's usage…");
    const c = contextCard(v.context, accountKind(session.account || "")); if (!c) return null;
    const b = busy[session.id] || "";
    if (!c.full) return h("div", { class: "ov-card" }, h("div", { class: "ov-card-h" }, h("b", null, "Context"), h("span", null, c.used)), bar(c.pct, "ok"), h("div", { class: "ov-card-p" }, c.note));
    const go = (what) => async () => {
      const id = session.id; if (busy[id]) return; busy[id] = what; onChange();
      const r = what === "carry" ? await actions.carryOn(session) : await actions.compact(id);
      delete busy[id]; say(id, r.ok ? (what === "carry" ? "" : "Compacting. " + c.tool + " summarises the chat now.") : r.error, !r.ok);
    };
    return h("div", { class: "ov-card ov-card--full" }, h("div", { class: "ov-card-h" }, h("b", null, "Context is full"), h("span", null, c.used)), bar(100, "err"), h("div", { class: "ov-card-p" }, c.note),
      actions ? h("div", { class: "ov-acts" },
        h("button", { type: "button", class: "btn btn--primary", disabled: !!b || session.alive === false, onClick: go("carry") }, b === "carry" ? "Starting…" : "Carry on in a new chat"),
        c.compact ? h("button", { type: "button", class: "btn", disabled: !!b || session.alive === false, onClick: go("compact") }, b === "compact" ? "Sending…" : "Compact now") : null) : null);
  }
  function tiles(v) {
    const t = limitTiles(v.limits);
    if (!t.length) return null;
    return h("div", { class: "ov-tiles" }, ...t.map((x) => h("div", { class: "ov-tile", title: x.hint || null }, h("div", { class: "ov-tile-t" }, x.title), h("div", { class: "ov-tile-n" }, x.pct + "%"), bar(x.pct), x.sub ? h("div", { class: "ov-tile-s" }, x.sub) : null)));
  }
  function costBlock(v) {
    if (!v.cost && v.tokens == null) return null;
    const can = v.rows.length || v.models.length;
    const top = h("div", { class: "ov-cost-l" }, h("div", { class: "ov-cost-n" }, v.cost ? v.cost.text : "", v.tokens != null ? h("span", { class: "ov-cost-tk" }, (v.cost ? " · " : "") + v.tokens + " tokens") : null),
      h("div", { class: "ov-cost-p" }, "At API list prices. Not billed on a subscription."));
    const btn = can ? h("button", { type: "button", class: "ov-cost", "aria-expanded": String(costOpen), title: v.cost ? v.cost.title : null, onClick: () => { costOpen = !costOpen; onChange(); } },
      top, h("span", { class: "ov-cost-x" }, costOpen ? "Hide" : "Breakdown", h("span", { class: "ov-chev" + (costOpen ? " on" : "") }, icon("chevron", 14)))) : h("div", { class: "ov-cost" }, top);
    const out = [btn];
    if (can && costOpen) {
      out.push(rowsCard(v.rows.map((r) => [r.label, r.value])));
      if (v.models.length) { out.push(heading("By model")); out.push(rowsCard(v.models.map((m) => [m.label, m.value]))); }
      for (const t of v.notes.slice(1)) out.push(h("div", { class: "empty-note" }, t));      // the first note is the list-price line above
    }
    return out;
  }
  function attachBlock(st, session, proj) {
    if (!(attachOffered(session) && openAttach)) return null;
    const gate = gateCtx({ features: st.features, mode: st.mode, linked: st.linked, switchOn: false });
    const kinds = [["skill", "Skill"], ...extraKinds(gate).map((k) => [k.type, k.one ? k.one.charAt(0).toUpperCase() + k.one.slice(1) : k.label]), ["memory", "Memory"]];
    const rows = resolveView(st.attach, { project: proj ? proj.name : null, chats: chatAliases(session) }).filter((r) => r.state !== "excluded");
    const chips = [];
    for (const [type, label] of kinds) {
      for (const r of rows.filter((x) => x.type === type)) {
        const mine = r.state === "ticked", from = r.source === "everywhere" ? "everywhere" : String(r.source).replace(/^project:/, "");
        const name = type === "memory" ? String(r.id).split(/[-/\\]/).filter(Boolean).pop() || r.id : r.id;
        chips.push(h("span", { class: "ov-att on", title: (KIND_LABEL[type] || label) + ": " + r.id + (mine ? ", this chat" : ", from " + from) }, h("span", { class: "ov-att-t" }, name),
          mine ? h("button", { type: "button", class: "ov-att-x", "aria-label": "Remove " + r.id, title: "Remove from this chat", onClick: async () => {
            const res = await setAttach(r.source, type, r.id, null);
            if (!res || !res.ok) say(session.id, (res && res.error) || "Could not remove it.", true); else refreshAttach();
          } }, icon("x", 12)) : h("span", { class: "ov-att-s" }, from)));
      }
      chips.push(h("button", { type: "button", class: "ov-att", title: "Attach a " + (TYPE_ONE[type] || label.toLowerCase()) + " to this chat", onClick: () => openAttach(session, type) }, "+ " + label));
    }
    return [heading("Attach to this chat"), h("div", { class: "ov-chips" }, ...chips)];
  }
  function stopBlock(session) {
    const alive = session.alive !== false;
    if (stopFor !== session.id) { stopFor = session.id; stopArmed = 0; }
    if (stopArmed && Date.now() - stopArmed > 5000) stopArmed = 0;      // an armed Stop lets go after 5 s
    const tool = toolFull(accountKind(session.account || ""));
    const text = !alive ? "This chat is not running." : stopArmed ? "Sure? Everything it is running stops too." : "Ends this chat's " + tool + " process. The chat stays in the list and can be resumed.";
    const stop = alive ? h("button", { type: "button", class: "btn ov-stop " + (stopArmed ? "btn--armed" : "btn--danger"), onClick: async () => {
      if (!stopArmed) { stopArmed = Date.now(); onChange(); return; }
      stopArmed = 0; const id = session.id;
      const r = net && net.remote ? await net.postJson("/api/terminals/kill", { id }) : await terminalAction("kill", id);
      say(id, r && r.ok ? "Chat stopped. Resume it from the chat list." : (r && r.error) || "Could not stop this chat.", !(r && r.ok));
    } }, stopArmed ? "Yes, stop it" : "Stop chat") : null;
    const out = [h("div", { class: "ov-stopcard" }, h("div", { class: "ov-stop-p" }, text), stop)];
    // Byx Desktop with Sync: the copy of this chat on the Linked Servers goes too (a tombstone on each; sync-desktop.js forget). Asked, never automatic.
    if (transportMode() === "desktop" && !(net && net.remote)) out.push(h("div", { class: "ov-acts" }, armedButton({ label: "Delete synced copies", confirmLabel: "Click again to delete them on your Servers", armKey: "sync:" + session.id, onConfirm: async () => {
      const r = await forgetSynced(session.id);
      say(session.id, r && r.ok ? (r.deleting ? "Deleting the copy on " + r.deleting + " Server" + (r.deleting === 1 ? "" : "s") + ". This chat is not synced again." : "No Server has a copy. This chat is not synced again.") : (r && r.error) || "Could not delete the synced copies.", !(r && r.ok));
    } })));
    return out;
  }
  /** Draw the tab into body. session: termAsSession(); td: termPanel.js terminalPanelData() (siblings, login, raw: the terminal summary). */
  function render(body, st, session, td) {
    const proj = sessionProject(session, st.projects);
    // No polled account limit here (Byx does not poll usage): the tiles are the windows a chat's own transcript carries (a Codex chat's rate limits).
    const ts = st.termStats, v = usageView(ts ? ts.stats : null, { id: session.id, statsFor: ts ? ts.id : "" });
    const box = h("div", { class: "ov" });
    box.append(chipRow(session), pathRow(session));
    if (note.id === session.id && note.text) box.append(h("div", { class: "ov-note" + (note.err ? " ov-note--err" : ""), role: "status" }, note.text));
    const put = (x) => { if (x) box.append(...[].concat(x).filter(Boolean)); };
    put(contextBlock(session, v)); put(tiles(v)); put(costBlock(v));
    const run = runningNow(td && td.raw ? { ...td.raw, alive: session.alive } : session);
    box.append(heading("Running now"), rowsCard(run.map((r) => [r.label, r.value, r.list ? (anchor) => openAgentList(anchor, { net: net || localNet, id: session.id, onOpen: (agent) => onAgent((net && net.remote ? location.hash.split("?")[0] : "#/sessions/" + encodeURIComponent(session.id)) + agentQuery(agent)) }) : null])), h("div", { class: "ov-sep" }));
    box.append(heading("Project"), h("div", { class: "ov-chips" }, proj
      ? [h("span", { class: "ovc" }, h("i", { class: "ovc-sq", style: { background: projColor(proj.path || proj.name) } }), proj.name), proj.branch ? h("span", { class: "ovc mono" }, icon("branch", 13), proj.branch) : null]
      : h("span", { class: "ovc ovc--muted" }, "Not a saved project")));
    put(attachBlock(st, session, proj));
    const alive = session.alive !== false, live = web ? web.liveFor(session.id) : { open: false };
    box.append(heading("Process"), rowsCard([
      ["PID", h("span", { class: "mono" }, session.pid && alive ? String(session.pid) : "not running")],
      ["Up for", alive && session.started ? upFor(Date.now() - session.started) : "not running"],
      ["Browser", live.open ? (live.paused ? "Open, you are driving" : live.busy ? "Open, the agent is driving" : "Open") : "Not open"],
      ["Sign-in", td && td.login ? td.login : "not known"],
    ]));
    put(stopBlock(session));
    body.append(box);
  }
  return { render };
}
