// Fleet (spec 6.6, concept #fleet): the machines Byx knows and the agents, terminals and browsers on them. Same family as the Library: topbar header with a
// summary pill and + Add machine, tabs with counts (Machines / Agents / Terminals / Browsers; an amber badge on Agents when chats need you), then
// the list card with the picked machine's detail beside it from 1100 px (#/fleet/<machine key>; below that the detail is its own page with Back).
// Real sources only: GET /api/terminals (Claude Code terminals and the sessions running outside Byx), GET /api/servers (SSH hosts and their last check), the Linked
// Servers (Desktop, lib/machines.js), and, on a Server's Web console, the records paired devices synced here. Nothing reports CPU,
// memory, an SSH host's chats or a browser list, so none is drawn; an SSH host's system shows only once a check reached it.
// Pure shaping (machine states in words, groups, counts, the lists the two dialogs show) lives in lib/fleet.js; the Machines list and its menus in ui/fleetTree.js.
import { byxText } from "../lib/brand.js";
import { projColor } from "../lib/projColor.js";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { armedButton, button, statusDot, modal, switchEl, segmented, topbar, pill, tag, ptag, acct, card, item, kv, sec, empty, banner, menu } from "../components.js";
import { createArms } from "../lib/armed.js";
import { relTime, ago, duration, projectOf, sessionProject, baseName, accountColor } from "../lib/group.js";
import { machineView, buildAgents, remoteAgents, filterAgents, syncFleetFilters, stopTarget, liveSet, stopAllMessage, closedWhy, markReady, pillState, PILL_LABEL, groupFleet, GROUPINGS, nowText, outsideOf, killOutsideMessage, withActivity, fleetPill, fleetTabCounts, FLEET_TABS, isFolded, agentMachineKey } from "../lib/fleet.js";
import { terminalAction, takeOverTerminal, killOutsideTerminal, killAllLive, killOrphan, checkServer, loadServerDetail } from "../lib/data.js";
import { showMachineDetail } from "./sidebarMachines.js";
import { serverState } from "../lib/servers.js";
import { syncedHash, syncedTitle, cliName, sizeText, deviceHealth, recordsOf } from "../lib/syncedChats.js";
import { postJson } from "../lib/socket.js";
import { featureOn } from "../lib/features.js";
import { seen } from "../lib/seen.js";
import { createFleetTree } from "./fleetTree.js";
import { HOME } from "../lib/fleetTree.js";
import { dragging } from "../lib/pointerDrag.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const PILL_KEY = { needs: "need", running: "run", ready: "info", idle: "idle", failed: "err", stopped: "idle" };
const DOT = { needs: "dot--needs", running: "dot--running", ready: "dot--live", idle: "dot--idle", failed: "dot--failed", stopped: "dot--stopped" };
const K = { tab: "byx.v2.fleet.view", by: "byx.v2.fleet.by", state: "byx.v2.fleet.state", folds: "byx.v2.fleet.agentFolds" };
const decodeKey = (id) => { try { return decodeURIComponent(id); } catch { return id; } };

// The full story behind a server's dot: what ssh was asked, what it answered, how many checks in a row have failed, and recent changes.
export function showServerDetail(s, refreshLists, moveTo) {      // moveTo(anchor, done): offered as a Move to folder button (the sidebar's, for a touch screen that cannot drag)
  const body = h("div", { class: "srvd" }, h("p", { class: "empty-note" }, "Loading…"));
  const stamp = (t) => (t ? new Date(t).toLocaleString() + " (" + relTime(t) + ")" : "never");
  const row = (k, v) => h("div", { class: "srvd-r" }, h("span", { class: "srvd-k" }, k), h("span", { class: "srvd-v" }, v));
  const m = modal({ title: s.alias, body, foot: [button("Check now", { variant: "primary", onClick: () => load(true) }), moveTo ? button("Move to folder", { onClick: (e) => moveTo(e.currentTarget, () => m.close()) }) : null, button("Close", { onClick: () => m.close() })] });
  async function load(recheck) {
    clear(body); body.append(h("p", { class: "empty-note" }, recheck ? "Checking…" : "Loading…"));
    if (recheck) await checkServer(s.alias);
    const d = await loadServerDetail(s.alias); if (recheck && refreshLists) refreshLists();
    clear(body);
    if (!d || !d.ok) { body.append(h("p", { class: "srvd-bad" }, "Could not load the details" + (d && d.error ? ": " + d.error : "") + ".")); return; }
    const st = d.status, v = serverState({ status: st }), sv = d.server;
    body.append(h("p", { class: "srvd-head" }, statusDot(v.ok ? "running" : v.tried ? "failed" : "idle", v.label), " ", h("b", null, v.ok ? "Reachable" : v.tried ? (st.state === "error" ? "Connected, but the check failed" : "Not reachable") : "Not checked yet")));
    if (!st) { body.append(h("p", { class: "empty-note" }, "This SSH host has not been checked yet. Press Check now (a host is only contacted when you ask).")); return; }
    if (st.error) body.append(h("p", { class: "srvd-err" }, st.error));
    if (d.hint) body.append(h("p", { class: "srvd-hint" }, d.hint));
    put(body, row("Host", (sv.user ? sv.user + "@" : "") + sv.host + (sv.port && sv.port !== 22 ? ":" + sv.port : "") + (sv.proxied ? " (via a jump host)" : "") + (sv.key ? " · key " + sv.key : "")),
      "project" in sv ? row("Opens in", sv.project ? sv.project : "nothing set: it runs its own command on connect") : null,
      row("Last checked", stamp(st.at)), row("In this state since", stamp(st.since)),
      st.state !== "online" ? row("Failed checks in a row", String(st.fails || 1)) : null, st.state !== "online" ? row("Last time it worked", stamp(st.lastOk)) : null,
      st.state === "online" ? row("System", (st.os || "?") + (st.claude && st.claude.installed ? " · Claude Code " + st.claude.version : " · Claude Code not installed")) : null);
    const dt = st.detail;
    if (dt) {
      body.append(h("h3", { class: "srvd-h" }, "What ssh did"), row("Probe", dt.probe === "windows" ? "Windows (PowerShell)" : "Linux / macOS"), row("Exit code", dt.timedOut ? "timed out and was stopped" : String(dt.code)), row("Took", dt.ms + " ms"),
        h("pre", { class: "srvd-pre" }, dt.command));
      body.append(h("h3", { class: "srvd-h" }, "ssh said (stderr)"), h("pre", { class: "srvd-pre" }, dt.stderr || "(nothing)"));
      if (dt.stdout) body.append(h("h3", { class: "srvd-h" }, "Output (stdout)"), h("pre", { class: "srvd-pre" }, dt.stdout));
    }
    if (d.history && d.history.length) body.append(h("h3", { class: "srvd-h" }, "Recent changes"), ...d.history.slice(0, 12).map((e) => row(new Date(e.at).toLocaleString(), e.state + (e.error ? " · " + e.error : ""))));
  }
  load(false);
}

export function createFleet({ ws, getState, nav, refreshTerms, refreshLists, refreshSynced = () => {}, setLayout = () => {}, machines = null }) {
  let tab = ls.get(K.tab, "machines"), by = ls.get(K.by, "state");
  let stateFilter = ls.get("byx.v2.fleet.state", "all"), accountFilter = "all", folds = {};
  try { folds = JSON.parse(ls.get(K.folds, "{}")) || {}; } catch { folds = {}; }
  if (!FLEET_TABS.some((t) => t[0] === tab)) tab = "machines";
  if (!GROUPINGS.some((g) => g[0] === by)) by = "state";
  const headSlot = h("div", { class: "tk-headslot fl-headslot" });
  const tabsEl = h("div", { class: "tabs wf-tabs tk-tabs fl-tabs", role: "tablist", "aria-label": "Fleet views" });
  const msg = h("div", { class: "fl-msg", role: "status", hidden: true });
  const content = h("div", { class: "fl-list", id: "fl-panel", role: "tabpanel" });
  const pane = h("aside", { class: "tk-detail fl-detail", "aria-label": "Machine details" });
  const el = h("section", { class: "page fleet", "aria-label": "Fleet" }, headSlot, tabsEl, msg, h("div", { class: "tk-cols fl-cols" }, h("div", { class: "tk-listcard fl-listcard" }, content), pane));
  let last = null, msgTimer = 0, picked = null;      // picked: Show its agents ({ key, label, keys }) filters the Agents tab to one machine (or folder), null for all
  const tree = createFleetTree({ nav, refreshLists, refreshTerms, setLayout, machines: machines || { list: () => [], retry() {}, startChat() {}, link() {} },
    onSelect: (s) => { picked = s; tab = "agents"; ls.set(K.tab, tab); if (last && last.route && last.route.id) nav("#/fleet"); else render(); },
    showDetail: (s) => showServerDetail(s, refreshLists), onChange: () => render() });
  // Every Stop, Kill, Remove and Take over here is a two-press button, and this page is rebuilt on every terminals update: their armed state lives in arms, keyed by
  // where the button is and what it acts on (a terminal id, an outside conversation, an orphan session), so a redraw between the two presses keeps it armed.
  const arms = createArms();
  const targetKey = (a) => { const tg = stopTarget(a); return tg ? (tg.kind === "outside" ? "outside:" + tg.sid : "terminal:" + tg.id) : "agent:" + a.key; };
  const say = (text) => { clear(msg); put(msg, ...byxText(text || "")); msg.hidden = !text; clearTimeout(msgTimer); if (text) msgTimer = setTimeout(() => say(""), 6000); };
  const fk = (node, key) => { if (node) node.setAttribute("data-fk", key); return node; };      // a focus key: render() puts the focus back on the rebuilt element
  const local = () => (last && last.mode === "desktop" ? "This computer" : "This machine");

  // Stop and Resume belong to terminals Byx runs. A plain resume of a conversation open outside Byx is refused (two processes on one conversation); "Take over" is the explicit way:
  // the server closes that process (only the one it reported for this conversation) and continues the conversation here.
  async function takeOver(a) {
    say("Closing the other Claude Code process…");
    const r = await takeOverTerminal(a);
    if (r && r.ok && r.terminal && r.terminal.id) { say(""); location.hash = "#/sessions/" + encodeURIComponent(r.terminal.id); return; }
    say((r && r.error) || "Could not take it over."); refreshTerms();
  }
  // Stop: a terminal Byx runs is stopped by its id; a Claude Code process running outside Byx is closed by its conversation id.
  async function stopAgent(a) {
    const tg = stopTarget(a); if (!tg) { say("Nothing live to stop."); return; }
    say("Stopping " + a.title + "…");
    const r = tg.kind === "outside" ? await killOutsideTerminal(tg.sid) : await terminalAction("kill", tg.id);
    if (r && r.ok) say("Stopped " + a.title + (tg.kind === "outside" ? ", which was running outside this console." : "."));
    else say((r && r.error) || "Could not stop " + a.title + ".");
    refreshTerms();
  }
  const stopButton = (a, { label = "Stop", confirmLabel = "Press again to stop", variant = "danger", at, after } = {}) => (stopTarget(a) ? fk(armedButton({ label, confirmLabel, variant, arms, armKey: "stop:" + at + ":" + targetKey(a), onConfirm: () => { if (after) after(); stopAgent(a); } }), "stop:" + at + ":" + a.key) : null);
  const takeOverButton = (a, variant = "ghost", at = "drawer", after) => fk(armedButton({ label: "Take over", confirmLabel: "Close it and take over", variant, arms, armKey: "takeover:" + at + ":" + a.key, onConfirm: () => { if (after) after(); takeOver(a); } }), "takeover:" + at + ":" + a.key);
  async function resumeRow(id) { const r = await terminalAction("resume", id); if (r && r.ok === false) say(r.error || "Could not resume this terminal."); refreshTerms(); }

  // ---- Stop all (header menu and the Agents tab): a dialog that lists what stops; its Stop is two-step (the first press arms it). Sessions Byx did not start are left alone unless ticked.
  function openStopAll() {
    const set = liveSet(agentsOf(last));
    if (!set.total) { say("Nothing is running."); return; }
    const row = (a) => { const p = projectOf(a.cwd, last.projects); return item(a.title, (p ? p.name : baseName(a.cwd) || "Home") + " · " + (a.account || "default"), pill(PILL_KEY[pillState(a)], PILL_LABEL[pillState(a)])); };
    const tick = set.outside.length ? h("input", { type: "checkbox", id: "sa-outside" }) : null;
    const slot = h("span", { class: "sa-go" });
    const n = () => set.terminals.length + (tick && tick.checked ? set.outside.length : 0);
    const draw = () => { const k = n(); clear(slot); put(slot, k ? armedButton({ label: "Stop all " + k, confirmLabel: "Press again to stop all " + k, variant: "danger", arms, armKey: "stopall:" + k, onConfirm: go }) : button("Nothing to stop", { disabled: true })); };
    async function go() { const withOutside = !!(tick && tick.checked); m.close(); say("Stopping…"); say(stopAllMessage(await killAllLive({ outside: withOutside }))); refreshTerms(); }
    if (tick) tick.addEventListener("change", draw);
    const m = modal({ title: "Stop all running chats?", cls: "fl-dlg", body: h("div", { class: "sa" },
      h("p", { class: "fl-p" }, ...byxText(set.terminals.length + " chat" + (set.terminals.length === 1 ? " is" : "s are") + " running. Each one stops and can be resumed later from its chat. Terminals that Byx did not start are left alone.")),
      set.terminals.length ? card(set.terminals.slice(0, 12).map(row), { list: true }) : null,
      set.terminals.length > 12 ? h("p", { class: "fl-p" }, "and " + (set.terminals.length - 12) + " more") : null,
      tick ? h("label", { class: "sa-tick", for: "sa-outside" }, tick, ...byxText(" Also close the " + set.outside.length + " running outside Byx (anything typed there but not sent is lost)")) : null),
      foot: [button("Cancel", { onClick: () => m.close() }), slot] });
    draw();
  }

  // ---- Kill outside terminals (Terminals tab): lists what it kills first; its Kill is two-step.
  function openKillOutside() {
    const list = outsideOf(agentsOf(last));
    if (!list.length) { say("Nothing is running outside."); return; }
    const k = list.length;
    const m = modal({ title: byxText("Kill terminals outside Byx?"), cls: "fl-dlg", body: h("div", { class: "ko" },
      banner("need", "", byxText("Byx did not start these. Killing one ends its session at once; anything it had not saved is lost.")),
      card(list.map((a) => item([h("span", { class: "mono" }, "claude"), a.pid ? " · pid " + a.pid : ""], (a.cwd || "~") + (a.started ? " · started " + ago(a.started) : ""))), { list: true })),
      foot: [button("Cancel", { onClick: () => m.close() }), armedButton({ label: "Kill " + k + " process" + (k === 1 ? "" : "es"), confirmLabel: "Press again to kill " + k, variant: "danger", arms, armKey: "killout:" + k, onConfirm: async () => {
        m.close(); say("Killing…");
        const res = []; for (const a of list) { const tg = stopTarget(a); res.push(tg && tg.kind === "outside" ? await killOutsideTerminal(tg.sid) : { ok: false, error: "nothing to kill" }); }
        say(killOutsideMessage(res)); refreshTerms();
      } })] });
  }

  // ---- the agent detail sheet: a right sheet on wide screens, a sheet on phones. Built once when opened; its buttons close it before they act.
  function openAgent(a) {
    const st = last, p = projectOf(a.cwd, st.projects), t = a.terminal;
    const ps = pillState(a);
    let m = null;
    const done = () => { if (m) m.close(); };
    const foot = [];
    if (t && t.live) foot.push(stopButton(a, { at: "drawer", after: done }));
    else if (a.outsideInfo) foot.push(stopButton(a, { at: "drawer", after: done }), takeOverButton(a, "ghost", "drawer", done));
    else if (t) foot.push(button("Resume", { onClick: () => { done(); resumeRow(a.id); } }));
    if (t) foot.push(h("a", { class: "btn pri", href: "#/sessions/" + encodeURIComponent(a.id), onClick: done }, ps === "needs" ? "Answer" : "Open chat"));
    const body = h("div", { class: "fl-agent" },
      h("div", { class: "chipsrow" }, p ? ptag(p.name, projColor(p.path || p.name)) : tag(baseName(a.cwd) || "Home"), t ? null : tag("pid " + (a.pid || "?")), pill(PILL_KEY[ps], PILL_LABEL[ps])),
      kv([["Doing now", byxText(nowText(a))], ["Account", acct(a.account || "default", accountColor(a.account))], ["Machine", local()], ["Folder", h("span", { class: "mono" }, a.cwd || "~")],
        ["Up", (a.started ? duration(Date.now() - a.started) : "not running") + (a.lastAt ? " · last active " + ago(a.lastAt) : "")], ...(t ? [["Model", a.model || "default"], ["Turns", String(a.turns || 0)]] : [])]),
      a.outsideInfo ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, ...byxText("Running outside Byx")), h("span", null, "This conversation is open in a Claude Code terminal on this computer" + (a.outsideInfo.pid ? " (pid " + a.outsideInfo.pid + ")" : "") + ". Take over closes that process and carries on the same conversation here, with its whole history. Anything typed there but not sent is lost.")) : null,
      a.needsInput ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, "Waiting for you"), h("span", null, a.needsInput.message || "A permission prompt is open in this terminal.")) : null,
      a.closedNote ? h("div", { class: "fd-note" }, h("b", null, ...byxText("Closed by Byx")), h("span", null, ...byxText(closedWhy(t) + ". The conversation is kept: Resume carries it on."))) : null,
      a.memNote ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, "Near its memory limit"), h("span", null, ...byxText(a.memNote))) : null,
      a.error ? h("div", { class: "fd-note fd-note--err" }, h("b", null, "Last error"), h("span", null, String(a.error).slice(0, 300))) : null);
    m = modal({ title: a.title, body, foot: foot.filter(Boolean), cls: "fl-sheet" });
  }

  // ---- header: "Fleet", the note, the pill ("4 running · 7 of 10 machines up"), a ... menu (Stop all, Kill outside), + Add machine (SSH host, pair or link, folder)
  function drawHead(st, agents, views) {
    const live = liveSet(agents).total, outside = outsideOf(agents).length;
    const more = fk(h("button", { class: "iconbtn fl-hmore", type: "button", "aria-label": "More Fleet actions", "aria-haspopup": "menu", title: "Stop all and more",
      onClick: (e) => menu(e.currentTarget, [{ label: "Stop all…", value: "stop", disabled: !live, hint: live ? live + " running" : "nothing running" }, ...(outside ? [{ label: byxText("Kill terminals outside Byx…"), value: "kill", hint: String(outside) }] : []), { label: "Check all SSH hosts", value: "check", disabled: !(st.servers || []).length }],
        (it) => { if (it.value === "stop") openStopAll(); else if (it.value === "kill") openKillOutside(); else checkAll(st); }) }, icon("dots", 18)), "hmore");
    const add = fk(h("button", { class: "btn btn--primary wf-new tk-new fl-add", type: "button", "aria-haspopup": "menu", "aria-label": "Add machine", onClick: (e) => tree.addMenu(e.currentTarget) }, icon("plus", 15), h("span", { class: "tk-new-l" }, "Add machine"), h("span", { class: "tk-new-s" }, "Add")), "add");
    clear(headSlot);
    put(headSlot, topbar({ title: "Fleet", sub: byxText("Every machine Byx knows and the agents running on them") },
      h("span", { class: "tk-load fl-sum", "aria-label": "Fleet summary" }, h("span", { class: "dot" + (live ? " dot--running" : " dot--idle") }), fleetPill(agents, views)), more, add));
  }
  async function checkAll(st) { say("Checking every SSH host…"); await Promise.all((st.servers || []).map((s) => checkServer(s.alias))); say(""); refreshLists(); }

  function drawTabs(counts) {
    clear(tabsEl);
    for (const [id, label] of FLEET_TABS) {
      const n = counts[id];
      tabsEl.append(fk(h("button", { type: "button", role: "tab", class: "tab" + (tab === id ? " on" : ""), "aria-selected": String(tab === id), "aria-controls": "fl-panel",
        onClick: () => { tab = id; ls.set(K.tab, id); if (id === "terminals") refreshTerms(); if (last && last.route && last.route.id && id !== "machines") nav("#/fleet"); else render(); } },
        label, h("span", { class: "tab-n" }, String(n)), id === "agents" && counts.needs ? h("span", { class: "tab-n tab-n--warn", "aria-label": counts.needs + " need you", title: counts.needs + " need you" }, String(counts.needs)) : null), "tab:" + id));
    }
  }

  // ---- the picked machine's detail: state pill and last check, name, kind, the red note, New chat here / Terminal / Check now, Running here, Stop all here
  function drawDetail(st, agents, views, key) {
    clear(pane);
    const mc = tree.machine(st, key), v = views.get(key) || (mc ? machineView(mc, { agents }) : null);      // a removed host (Show removed hosts) is not in views, its detail still reads
    put(pane, h("a", { class: "tk-back", href: "#/fleet" }, icon("chevron", 16), "Fleet"));
    if (!mc || !v) { put(pane, h("div", { class: "empty tk-empty" }, h("b", null, "Not here any more"), h("p", null, "This machine was removed or is not linked now."), h("a", { class: "btn", href: "#/fleet" }, "Back to Fleet"))); return; }
    const body = h("div", { class: "tk-dbody fl-dbody" });
    const spill = v.state === "up" ? "running" : v.state === "down" ? "failed" : v.state === "retry" ? "needs" : "";
    put(body, h("div", { class: "tk-dmeta" }, h("span", { class: "tk-spill" + (spill ? " tk-spill--" + spill : "") }, v.pill), h("span", { class: "tk-dkind" }, v.checked)));
    put(body, h("h3", { class: "tk-dtitle" }, mc.label), h("div", { class: "tk-dwhere fl-dkind" }, mc.label !== mc.name ? mc.name + " · " + v.kindLine : v.kindLine));
    if (v.error) put(body, h("div", { class: "tk-why tk-why--err" }, ...byxText(v.error)));
    const acts = h("div", { class: "tk-dacts" });
    if (tree.canNew(mc, false)) put(acts, h("button", { class: "btn btn--primary", type: "button", onClick: () => tree.newChatOn(mc, false) }, "New chat here"));
    if ((mc.kind === "home" || mc.kind === "server") && tree.canNew(mc, true)) put(acts, h("button", { class: "btn", type: "button", onClick: () => tree.newChatOn(mc, true) }, "Terminal"));
    if (mc.kind === "ssh") put(acts, fk(h("button", { class: "btn btn--ghost fl-dcheck", type: "button", onClick: async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = "Checking…"; await checkServer(mc.s.alias); refreshLists(); say(mc.label + ": checked."); } }, "Check now"), "check:" + key));
    if (mc.kind === "server") put(acts, h("button", { class: "btn btn--ghost fl-dcheck", type: "button", onClick: () => { tree.check(mc); say("Connecting to " + mc.label + " again…"); } }, "Check now"));
    if (mc.kind === "ssh") put(acts, h("button", { class: "btn btn--ghost", type: "button", onClick: () => showServerDetail(mc.s, refreshLists) }, "Details"));
    if (mc.kind === "server") put(acts, h("button", { class: "btn btn--ghost", type: "button", onClick: () => showMachineDetail(mc.m.id, machines) }, "Details"));
    put(acts, h("button", { class: "iconbtn fl-dmore", type: "button", "aria-label": "More for " + mc.label, "aria-haspopup": "menu", onClick: (e) => tree.machineMenu(e.currentTarget, { ...mc, node: mc.node }) }, icon("dots", 18)));
    put(body, acts);
    // Running here: this computer's live chats, or a connected Linked Server's. Byx sees no chats on an SSH host, so it says so instead of "nothing".
    put(body, h("h4", { class: "tk-dsec" }, "Running here"));
    if (mc.kind === "home" || mc.kind === "server") {
      const here = agents.filter((a) => a.live && agentMachineKey(a) === key);
      if (here.length) {
        put(body, h("div", { class: "fl-runlist" }, ...here.slice(0, 30).map((a) => { const p = a.source === "linked" ? sessionProject(a, st.projects) : projectOf(a.cwd, st.projects), ps = pillState(a);
          return h("a", { class: "fl-run", href: a.href || "#/sessions/" + encodeURIComponent(a.id) }, h("span", { class: "dot " + DOT[ps] }),
            h("span", { class: "fl-mmain" }, h("span", { class: "fl-mname" }, a.title), h("span", { class: "fl-msub" }, [a.account || "default", p ? p.name : baseName(a.cwd) || "Home", PILL_LABEL[ps]].join(" · ")))); }),
          here.length > 30 ? h("p", { class: "tk-hint fl-runmore" }, "and " + (here.length - 30) + " more on the Agents tab") : null));
        const set = liveSet(here), n = set.terminals.length;      // like Stop all above: a Claude Code running outside Byx is left alone (Kill terminals outside Byx, or its own Stop, closes it)
        if (n) put(body, fk(armedButton({ label: "Stop all here", confirmLabel: "Tap again to stop " + n, variant: "danger", arms, armKey: "stophere:" + key + ":" + n, onConfirm: async () => {
          say("Stopping…"); const res = []; for (const a of set.terminals) { const tg = stopTarget(a); res.push(await terminalAction("kill", tg.id)); }
          const bad = res.filter((r) => !r || !r.ok).length; say(bad ? bad + " of " + res.length + " could not be stopped." : "Stopped " + res.length + "."); refreshTerms();
        } }), "stophere:" + key));
        if (set.outside.length) put(body, h("p", { class: "tk-hint" }, ...byxText(set.outside.length + " running outside Byx " + (set.outside.length === 1 ? "is" : "are") + " not stopped here. Stop one from its own row, or use Kill terminals outside Byx in the Fleet menu.")));
      } else put(body, h("p", { class: "tk-hint" }, v.state === "up" ? "Nothing running on this machine." : "Nothing known: it is not connected."));
    } else if (mc.kind === "device") put(body, h("p", { class: "tk-hint" }, "A paired desktop app's chats run on that PC. Its synced records are on the Agents tab."));
    else put(body, h("p", { class: "tk-hint" }, ...byxText("Byx does not list the chats on an SSH host. New chat here opens one on it where that is supported.")));
    put(pane, body);
  }

  // ---- Machines tab (ui/fleetTree.js): the groups and rows; the detail beside it
  function drawMachines(st, agents, key) {
    put(content, tree.draw(st, key, agents));
  }

  // ---- Agents tab: grouped (state, project or account), each group folds (Stopped starts folded), Live only, Stop all, and the synced devices
  function agentRow(a, st) {
    const linked = a.source === "linked", p = linked ? sessionProject(a, st.projects) : projectOf(a.cwd, st.projects), ps = pillState(a), t = a.terminal;
    const where = linked ? a.machine.name : null;
    const sub = [where, p ? p.name : baseName(a.cwd) || "Home"].filter(Boolean).join(" · ") + " · ";      // a project named byx stays plain: only the status words get the brand word
    const main = [h("span", { class: "dot fl-mdot " + DOT[ps] }), h("span", { class: "fl-mmain" }, h("span", { class: "fl-mname" }, a.title), h("span", { class: "fl-msub" }, sub, ...byxText(nowText(a)))),
      h("span", { class: "fl-aacc" }, h("span", { class: "fl-adot", style: { background: accountColor(a.account) } }), a.account || "default")];
    const open = linked ? a.href : t ? "#/sessions/" + encodeURIComponent(a.id) : null;
    const rowEl = open ? h("a", { class: "fl-arow-main", href: open, title: ps === "needs" ? "Answer" : "Open the chat" }, ...main) : fk(h("button", { type: "button", class: "fl-arow-main", title: "Details", onClick: () => openAgent(a) }, ...main), "ag:" + a.key);
    return h("div", { class: "fl-arow" + (ps === "needs" ? " need" : "") }, rowEl,
      linked ? null : fk(h("button", { type: "button", class: "iconbtn fl-ainfo", "aria-label": "Details for " + a.title, title: "Details, Stop, Resume", onClick: () => openAgent(a) }, icon("info", 16)), "det:" + a.key));
  }
  function drawAgents(st, all) {
    if (!all.length) { put(content, empty({ title: "No agents yet", text: "Start a chat or a terminal and it shows up here.", action: h("a", { class: "btn pri", href: "#/new", onClick: (e) => { e.preventDefault(); location.hash = "#/new?fresh=" + Date.now().toString(36); } }, "New chat") })); return; }
    const live = stateFilter === "live", nLive = liveSet(all).total;
    const grouping = segmented({ label: "Group agents", value: by, options: GROUPINGS.map(([value, label]) => ({ value, label })), onChange: (v) => { by = v; ls.set(K.by, v); render(); } });
    put(content, h("div", { class: "fl-abar-row" },
      picked ? fk(h("button", { class: "wf-chip on fl-picked", type: "button", title: "Show every machine's agents", onClick: () => { picked = null; render(); } }, "On " + picked.label, icon("x", 13)), "picked") : null,
      fk(h("button", { class: "wf-chip" + (live ? " on" : ""), type: "button", "aria-pressed": String(live), onClick: () => { stateFilter = live ? "all" : "live"; ls.set(K.state, stateFilter); render(); } }, "Live only"), "liveonly"),
      h("span", { class: "grow" }), grouping,
      fk(button("Stop all…", { onClick: openStopAll, disabled: !nLive, title: nLive ? "Stop every running chat, with a list to confirm" : "Nothing is running" }), "stopall")));
    const agents = filterAgents(all, { state: stateFilter, account: accountFilter }).filter((a) => !picked || picked.keys.includes(agentMachineKey(a)));
    if (!agents.length && picked) { put(content, empty({ title: "No agents on " + picked.label, text: "Nothing is running there right now.", action: button("All machines", { onClick: () => { picked = null; render(); } }) })); return; }
    if (!agents.length) { put(content, empty({ title: "Nothing is live right now", action: button("Show all agents", { onClick: () => { stateFilter = "all"; ls.set(K.state, "all"); render(); } }) })); return; }
    for (const g of groupFleet(agents, by, st.projects)) {
      const shut = isFolded(folds, g.key);
      put(content, h("button", { type: "button", class: "tk-ghead" + (g.key === "s:needs" ? " tk-ghead--needs" : ""), "aria-expanded": String(!shut), onClick: () => { folds = { ...folds, [g.key]: !shut }; ls.set(K.folds, JSON.stringify(folds)); render(); } },
        h("span", { class: "tk-chev" + (shut ? "" : " open") }, icon("chevron", 14)), g.account ? h("span", { class: "fl-adot", style: { background: accountColor(g.account) } }) : g.project ? h("span", { class: "wf-pdot", style: { background: projColor(g.path || g.label) } }) : null, g.label, h("span", { class: "tk-gn" }, String(g.agents.length))));
      if (shut) continue;
      for (const a of g.agents.slice(0, 300)) put(content, agentRow(a, st));
      if (g.agents.length > 300) put(content, h("p", { class: "tk-hint fl-more" }, "and " + (g.agents.length - 300) + " more. Group them another way or use Live only to see fewer."));
    }
  }

  // ---- Terminals tab: one row per terminal (id, folder, account, up for, state) with Open, Take over and Kill; the processes outside Byx with "Kill outside terminals…"
  function drawTerminals(st, agents) {
    const info = st.terms;
    if (info.available === false) put(content, banner("err", "Terminals are not available on this machine.", info.reason || "Terminal support is not installed."));
    const orphans = info.orphans || [];
    if (orphans.length) {
      put(content, h("div", { class: "tk-ghead tk-ghead--needs fl-static" }, orphans.length + " terminal session" + (orphans.length === 1 ? "" : "s") + " with no chat"),
        h("p", { class: "tk-hint fl-pad" }, ...byxText("Still running in Byx's tmux, but no terminal here owns " + (orphans.length === 1 ? "it" : "them") + ". Stop ends the session and everything it started.")));
      for (const o of orphans) put(content, h("div", { class: "fl-trow" }, h("span", { class: "dot fl-mdot dot--needs" }), h("span", { class: "fl-mmain" }, h("span", { class: "fl-mname mono" }, o.name), h("span", { class: "fl-msub" }, o.pid ? "pid " + o.pid : "no chat")),
        h("span", { class: "fl-tacts" }, fk(armedButton({ label: "Stop", confirmLabel: "Press again to stop", variant: "danger", arms, armKey: "orphan:" + o.name, onConfirm: async () => { const r = await killOrphan(o.name); say(r && r.ok ? "Stopped " + o.name + "." : (r && r.error) || "Could not stop " + o.name + "."); refreshTerms(); } }), "orphan:" + o.name))));
    }
    const rows = agents.filter((a) => a.source === "terminal"), outside = outsideOf(agents);
    if (!rows.length && !outside.length) { put(content, empty({ title: "No terminals", text: "Terminals you started (Claude Code, GitHub Copilot or OpenAI Codex) appear here, and stay here after a restart so they can be resumed." })); return; }
    if (outside.length) put(content, h("div", { class: "fl-trow fl-trow--out" }, h("span", { class: "dot fl-mdot dot--needs" }), h("span", { class: "fl-mmain" }, h("span", { class: "fl-mname" }, ...byxText(outside.length + " Claude process" + (outside.length === 1 ? "" : "es") + " outside Byx")), h("span", { class: "fl-msub" }, ...byxText("Started from a shell, not by Byx"))),
      h("span", { class: "fl-tacts" }, fk(button("Kill outside terminals…", { variant: "warn", onClick: openKillOutside }), "killout"))));
    const sorted = rows.slice().sort((a, b) => (Number(!!(b.terminal && b.terminal.live)) - Number(!!(a.terminal && a.terminal.live))) || (b.lastAt || 0) - (a.lastAt || 0));
    for (const a of sorted.slice(0, 400)) {
      const t = a.terminal, ps = pillState(a);
      const acts = h("span", { class: "fl-tacts" }, h("a", { class: "btn", href: "#/sessions/" + encodeURIComponent(a.id) }, "Open"),
        a.outsideInfo && !t.live ? takeOverButton(a, "ghost", "row") : null,
        t.live || a.outsideInfo ? stopButton(a, { label: "Kill", confirmLabel: "Press again to kill", variant: "ghost", at: "row" })
          : [button("Resume", { onClick: () => resumeRow(a.id) }), fk(armedButton({ label: "Remove", confirmLabel: "Press again to remove", variant: "ghost", arms, armKey: "remove:" + a.id, onConfirm: async () => { await terminalAction("remove", a.id); refreshTerms(); } }), "remove:" + a.id)]);
      const sub = [a.account || "default", t.live ? (a.started ? "up " + duration(Date.now() - a.started) : "running") : "not running", PILL_LABEL[ps], a.closedNote || "", t.source && t.source !== "ui" ? "from " + t.source : ""].filter(Boolean).join(" · ");
      put(content, h("div", { class: "fl-trow" + (ps === "needs" ? " need" : "") }, h("span", { class: "dot fl-mdot " + DOT[ps] }),
        h("span", { class: "fl-mmain" }, h("span", { class: "fl-mname" }, h("span", { class: "mono" }, a.id), " · " + (a.cwd || "~")), h("span", { class: "fl-msub" }, ...byxText(sub))), acts));
    }
    if (sorted.length > 400) put(content, h("p", { class: "tk-hint fl-more" }, "and " + (sorted.length - 400) + " older terminals"));
  }

  // ---- Browsers tab: each chat has its own live browser (v2/livebrowser.js, up to three at once), watched in that chat's Web tab. There is no list of open
  // browsers to read, so this shows the running chats, each with the way to its browser (build choice: no made-up picture).
  function drawBrowsers(st, agents) {
    const live = agents.filter((a) => a.terminal && a.terminal.live);
    put(content, h("p", { class: "tk-hint fl-pad" }, "Each chat has its own live browser, up to three at once. An agent drives it; you watch it and can take over in the chat's Web tab."));
    if (!live.length) { put(content, empty({ title: "No running chats", text: "A chat's browser can be watched here once the chat is running." })); return; }
    for (const a of live) { const p = projectOf(a.cwd, st.projects), ps = pillState(a);
      put(content, h("a", { class: "fl-arow-main fl-brow", href: "#/sessions/" + encodeURIComponent(a.id), title: "Opens in the chat's Web tab" }, h("span", { class: "dot fl-mdot " + DOT[ps] }),
        h("span", { class: "fl-mmain" }, h("span", { class: "fl-mname" }, "Browser for " + a.title), h("span", { class: "fl-msub" }, [p ? p.name : baseName(a.cwd) || "Home", a.account || "default", PILL_LABEL[ps]].join(" · "))),
        h("span", { class: "fl-mnote fl-mnote--dim" }, "Open chat"))); }
  }

  // ---- Synced from devices (a Server's Web console only; v2/synced.js): the read-only records paired Byx Desktops sent, one card per device. Open and Delete only:
  // Sync carries no live state, so there is no Stop, Resume or take-over here. "Delete this device's records" empties it (a device still paired cannot send them back by itself).
  function drawSynced(st) {
    if (st.mode === "desktop") return;
    const sy = st.synced || { devices: [], records: [] };
    if (!sy.devices.length && !sy.accept) return;
    let accept = null;
    if (sy.accept) {
      const sw = switchEl({ checked: sy.accept.on, label: "Accept synced records", onChange: async (v) => {
        const r = await postJson("/api/v2/synced/accept", { on: v });
        say(r && r.ok ? (v ? "Synced records are accepted again." : "Sync from paired devices is refused now. The records already here stay.") : (r && r.error) || "Could not change it."); refreshSynced();
      } });
      if (sy.accept.env) { sw.disabled = true; sw.setAttribute("aria-disabled", "true"); }
      accept = h("label", { class: "chk fl-accept", title: sy.accept.env ? "BYX_SYNC is set here, so it decides" : "Paired devices may sync their chats here" }, fk(sw, "accept"), h("span", null, "Accept synced records"));
    }
    const box = h("div", { class: "fl-synced" });
    put(box, sec("Synced from devices", accept, tag("Read-only copies")));
    if (sy.accept && !sy.accept.on) put(box, h("p", { class: "fl-p", role: "status" }, "Sync from paired devices is refused now. The records already here stay."));
    if (!sy.devices.length) { put(box, h("p", { class: "fl-p" }, "No device has synced here yet.")); put(content, box); return; }
    for (const d of sy.devices) {
      const recs = recordsOf(sy.records, d.id);
      const del = fk(armedButton({ label: "Delete this device's records", confirmLabel: "Press again to delete", variant: "ghost", arms, armKey: "synced-device:" + d.id, onConfirm: async () => {
        const r = await postJson("/api/v2/synced/delete-device", { deviceId: d.id });
        say(r && r.ok ? "Deleted " + r.records + " synced record" + (r.records === 1 ? "" : "s") + " from " + d.name + "." : (r && r.error) || "Could not delete them."); refreshSynced();
      } }), "sdel:" + d.id);
      const warn = !d.paired || !!d.warn;
      put(box, card([h("div", { class: "ch" }, h("div", null, h("b", null, d.name), h("small", { class: warn ? "w" : "" }, deviceHealth(d))),
        h("span", { class: "chipsrow" }, h("span", { class: "fl-meta" }, recs.length + " record" + (recs.length === 1 ? "" : "s") + " · " + sizeText(d.used) + " of " + sizeText(d.limit) + (d.lastSync ? " · last sync " + ago(d.lastSync) : "")), del)),
        recs.length ? h("div", { class: "list" }, ...recs.map((r) => item(syncedTitle(r), cliName(r.cli) + (r.cwd ? " · " + (baseName(r.cwd) || r.cwd) : "") + (r.ended ? " · closed on the device" : ""),
          h("span", { class: "chipsrow" }, h("span", { class: "fl-meta" }, (relTime(r.lastActiveAt || r.syncedAt) || "") + " · " + sizeText(r.bytes)), h("a", { class: "btn btn--ghost", href: syncedHash(r) }, "Open"),
            fk(armedButton({ label: "Delete", confirmLabel: "Press again", variant: "ghost", arms, armKey: "synced:" + r.deviceId + "/" + r.cli + "/" + r.sid, onConfirm: async () => {
              const x = await postJson("/api/v2/synced/delete", { deviceId: r.deviceId, cli: r.cli, sid: r.sid }); say(x && x.ok ? "Deleted the synced copy of " + syncedTitle(r) + "." : (x && x.error) || "Could not delete it."); refreshSynced();
            } }), "sd:" + r.deviceId + "/" + r.sid)))))
          : h("p", { class: "fl-p" }, "No records from this device.")], { cls: "sdev" + (d.paired ? "" : " sdev--gone") }));
    }
    put(content, box);
  }

  // this computer's agents, then (Server switching) the Linked Servers' chats; Stop, Stop all and the Terminals and Browsers tabs only ever read the local ones
  const agentsOf = (st) => markReady([...buildAgents({ terminals: withActivity(st.terms.terminals, st.v2terms), outside: st.terms.outside || [] }), ...(st.switching ? remoteAgents(st.machines) : [])], (id) => seen.isReady(id));
  function render() {
    if (!last || dragging("fleet")) return;      // a machine row is being dragged: drawn again when it is let go
    const st = last, all = agentsOf(st), local = all.filter((a) => a.source !== "linked");
    const active = document.activeElement, key = active && el.contains(active) ? active.getAttribute("data-fk") || (active.getAttribute("data-value") && active.parentElement ? "seg:" + active.parentElement.getAttribute("aria-label") + ":" + active.getAttribute("data-value") : null) : null;
    const devices = st.mode === "desktop" ? [] : ((st.synced && st.synced.devices) || []).map((d) => ({ ...d, records: recordsOf(st.synced.records, d.id).length }));
    const stx = { ...st, fleetDevices: devices };
    const views = tree.views(stx, all);
    const selKey = st.route && st.route.id ? decodeKey(st.route.id) : null;
    if (selKey && tab !== "machines") { tab = "machines"; ls.set(K.tab, tab); }      // a machine's own address always shows the Machines tab
    el.classList.toggle("fleet--sel", !!selKey);
    el.classList.toggle("fleet--one", tab !== "machines");
    drawHead(st, all, views);
    drawTabs(fleetTabCounts(all, views.size));
    clear(content);
    if (tab === "machines") { drawMachines(stx, all, selKey); drawDetail(stx, all, views, selKey || HOME); }
    else { clear(pane); if (tab === "agents") { drawAgents(st, all); drawSynced(st); } else if (tab === "terminals") drawTerminals(st, local); else drawBrowsers(st, local); }
    if (key) {
      const sel = key.startsWith("seg:") ? null : '[data-fk="' + key.replace(/["\\]/g, "") + '"]';
      let back = sel ? el.querySelector(sel) : null;
      if (!back && key.startsWith("seg:")) { const [, label, value] = key.split(":"); back = [...el.querySelectorAll('[aria-label="' + label.replace(/["\\]/g, "") + '"] > button')].find((b) => b.getAttribute("data-value") === value) || null; }
      if (back) /** @type {HTMLElement} */ (back).focus();
    }
  }
  // Re-read the saved state filter on every show (see syncFleetFilters): the sidebar's "N live" badge sets it and then opens this page, which is not rebuilt.
  return { el, update(st) { last = st; ({ state: stateFilter } = syncFleetFilters((k) => ls.get(k, null), { state: stateFilter, account: "all" })); render(); } };
}
