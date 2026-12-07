// Fleet (spec 6.6, concept #fleet): every agent on this machine, its terminals and browsers, and the machines Byx knows. Rewritten for the redesign (R14).
// Real sources only: GET /api/terminals (Claude Code terminals and the sessions running outside Byx), GET /api/servers (SSH hosts), the Linked Servers (Desktop,
// lib/machines.js) and, on a Server's Web console, the records paired devices synced here. Nothing reports CPU, an SSH host's chats or a browser list, so none is drawn.
// Pure shaping (counts, groupings, machine cards, the lists the two dialogs show) lives in lib/fleet.js.
import { byxText } from "../lib/brand.js";
import { projColor } from "../lib/projColor.js";
import { h, clear, put } from "../lib/dom.js";
import { armedButton, button, statusDot, modal, switchEl, segmented, topbar, pill, tag, ptag, acct, card, item, kv, sec, meter, empty, banner } from "../components.js";
import { createArms } from "../lib/armed.js";
import { relTime, ago, duration, projectOf, sessionProject, baseName, accountColor } from "../lib/group.js";
import { buildAgents, remoteAgents, filterAgents, syncFleetFilters, STATUS_LABEL, stopTarget, liveSet, stopAllMessage, closedWhy, markReady, pillState, PILL_LABEL, fleetSummary, groupFleet, GROUPINGS, nowText, fleetSub, fleetSubTitle, machineCards, outsideOf, killOutsideMessage } from "../lib/fleet.js";
import { terminalAction, takeOverTerminal, killOutsideTerminal, killAllLive, killOrphan, checkServer, loadServerDetail } from "../lib/data.js";
import { serverState } from "../lib/servers.js";
import { openAddServer } from "./addServer.js";
import { syncedHash, syncedTitle, cliName, sizeText, deviceHealth, recordsOf } from "../lib/syncedChats.js";
import { postJson } from "../lib/socket.js";
import { featureOn } from "../lib/features.js";
import { seen } from "../lib/seen.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const TABS = [["agents", "Agents"], ["terminals", "Terminals"], ["browsers", "Browsers"]];
const PILL_KEY = { needs: "need", running: "run", ready: "info", idle: "idle", failed: "err", stopped: "idle" };
const MACHINE_PILL = { run: "run", need: "need", err: "err", idle: "idle" };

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

export function createFleet({ ws, getState, nav, refreshTerms, refreshLists, refreshSynced = () => {} }) {
  let tab = ls.get("byx.v2.fleet.tab", "agents"), by = ls.get("byx.v2.fleet.by", "state"), allHosts = false;
  let stateFilter = ls.get("byx.v2.fleet.state", "all"), accountFilter = "all";
  if (!TABS.some((t) => t[0] === tab)) tab = "agents";
  if (!GROUPINGS.some((g) => g[0] === by)) by = "state";
  const headSlot = h("div", { class: "fl-head" });
  const content = h("div", { class: "fl-body", id: "fl-panel", role: "tabpanel" });
  const msg = h("div", { class: "fl-msg", role: "status", hidden: true });
  const el = h("section", { class: "page fleet", "aria-label": "Fleet" }, headSlot, msg, content);
  let last = null, msgTimer = 0;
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

  // ---- Stop all (header): a dialog that lists what stops; its Stop is two-step (the first press arms it). Sessions Byx did not start are left alone unless ticked.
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

  // ---- the agent detail sheet (gap): a right sheet on wide screens, a sheet on phones. Built once when opened; its buttons close it before they act.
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

  // ---- header: "Fleet", "N machines · L live · M agents", the tabs and Stop all
  function drawHead(st, agents, nMachines) {
    const tabs = segmented({ tabs: true, label: "Fleet views", value: tab, controls: () => "fl-panel", options: TABS.map(([value, label]) => ({ value, label })),
      onChange: (v) => { tab = v; ls.set("byx.v2.fleet.tab", v); if (v === "terminals") refreshTerms(); render(); } });
    const live = liveSet(agents).total;
    const stopAll = fk(button("Stop all…", { onClick: openStopAll, disabled: !live, title: live ? "Stop every running chat, with a list to confirm" : "Nothing is running" }), "stopall");
    clear(headSlot); put(headSlot, topbar({ title: "Fleet", sub: fleetSub(nMachines, agents), subTitle: fleetSubTitle(agents) }, tabs, stopAll));
  }

  // ---- Agents tab
  function machinesSection(st, mc) {
    const checkAll = fk(button("Check all", { title: "Check every SSH host now (a host is only contacted when you ask)", disabled: !st.servers.length, onClick: async (e) => {
      const b = /** @type {HTMLButtonElement} */ (e.currentTarget); b.disabled = true; b.textContent = "Checking…"; await Promise.all(st.servers.map((s) => checkServer(s.alias))); refreshLists();
    } }), "checkall");
    const add = fk(button("+ Add SSH host", { onClick: () => openAddServer({ refreshLists }) }), "addsrv");
    const grid = h("div", { class: "machines" }, ...mc.cards.map((c) => {
      const s = c.alias ? st.servers.find((x) => x.alias === c.alias) : null;
      const name = s ? fk(h("button", { type: "button", class: "mach-n", title: "The full result of the last check", onClick: () => showServerDetail(s, refreshLists) }, c.name), "mach:" + c.key) : h("span", { class: "mach-n" }, c.name);
      return card([h("div", { class: "t" }, pill(MACHINE_PILL[c.tone], c.state), name, h("span", { class: "k" }, c.kind)),
        c.pct == null ? null : meter(c.pct, { label: c.name }),
        h("div", { class: "r" }, h("span", null, c.facts[0] || ""), s && c.state === "Unreachable" ? fk(h("button", { type: "button", class: "linkbtn", onClick: async (e) => { /** @type {HTMLButtonElement} */ (e.currentTarget).disabled = true; await checkServer(s.alias); refreshLists(); } }, "Retry"), "retry:" + s.alias) : h("span", null, c.facts[1] || ""))], { cls: "mach" });
    }));
    const more = mc.more.n ? h("div", { class: "more" }, mc.more.n + " more SSH host" + (mc.more.n === 1 ? "" : "s") + " not checked yet", ...mc.more.tags.map((t) => tag(t)), mc.more.n > 3 ? tag("+" + (mc.more.n - 3)) : null,
      fk(h("button", { type: "button", class: "linkbtn", onClick: () => { allHosts = true; render(); } }, "Show all"), "hosts-all")) : null;
    return [sec("Machines", checkAll, add), grid, more].filter(Boolean);
  }
  function agentRow(a, st) {
    const linked = a.source === "linked";      // a chat on a Linked Server: Open only (Stop and Details are this computer's), its machine named in a tag
    const p = linked ? sessionProject(a, st.projects) : projectOf(a.cwd, st.projects), color = p ? projColor(p.path || p.name) : "var(--line2)", ps = pillState(a), t = a.terminal;
    const action = linked ? h("a", { class: "btn" + (ps === "needs" ? " warn" : ""), href: a.href }, "Open") : t ? h("a", { class: "btn" + (ps === "needs" ? " warn" : ""), href: "#/sessions/" + encodeURIComponent(a.id) }, ps === "needs" ? "Answer" : "Open")
      : fk(button("Details", { onClick: () => openAgent(a) }), "det:" + a.key);
    return h("div", { class: "ag" + (ps === "needs" ? " need" : ""), style: { boxShadow: "inset 3px 0 0 " + color } },
      h("div", { class: "w" }, fk(h("button", { type: "button", class: "ag-t", title: linked ? "Open the chat" : "Details", onClick: linked ? () => { location.hash = a.href; } : () => openAgent(a) }, a.title), "ag:" + a.key),
        h("span", null, p ? ptag(p.name, color) : tag(baseName(a.cwd) || "Home"), " ", linked ? tag(a.machine.name) : null, linked ? null : t ? h("span", { "data-term": a.id }) : a.pid ? h("span", { class: "mono" }, "pid " + a.pid) : null)),
      h("div", { class: "now" }, ...byxText(nowText(a))),
      pill(PILL_KEY[ps], PILL_LABEL[ps] + (a.lastAt ? " · " + relTime(a.lastAt) : "")),
      acct(a.account || "default", accountColor(a.account)),
      action);
  }
  function drawAgents(st, all, mc) {
    if (!all.length) {
      content.append(empty({ title: "No agents yet", text: "Start a chat or a terminal and it shows up here.", action: h("a", { class: "btn pri", href: "#/new", onClick: (e) => { e.preventDefault(); location.hash = "#/new?fresh=" + Date.now().toString(36); } }, "New chat") }), ...machinesSection(st, mc));
      return;
    }
    const cards = fleetSummary(all, { capacity: st.terms.capacity, on: (cap) => featureOn(cap, st.gate || st), state: st });
    content.append(h("div", { class: "sum" }, ...cards.map((c) => card([h("span", { class: "n" }, c.n), h("span", { class: "l" }, c.label)], { cls: c.need ? "need" : "" }))));
    content.append(...machinesSection(st, mc));
    const grouping = segmented({ label: "Group agents", value: by, options: GROUPINGS.map(([value, label]) => ({ value, label })), onChange: (v) => { by = v; ls.set("byx.v2.fleet.by", v); render(); } });
    const live = stateFilter === "live";
    content.append(sec("Agents", live ? fk(button("Live only · show all", { size: "sm", onClick: () => { stateFilter = "all"; ls.set("byx.v2.fleet.state", "all"); render(); } }), "liveonly") : null, grouping));
    const agents = filterAgents(all, { state: stateFilter, account: accountFilter });
    if (!agents.length) { content.append(empty({ title: "Nothing is live right now", action: button("Show all agents", { onClick: () => { stateFilter = "all"; ls.set("byx.v2.fleet.state", "all"); render(); } }) })); return; }
    const groups = groupFleet(agents, by, st.projects);
    const rows = [];
    for (const g of groups) {
      if (by !== "state") rows.push(h("div", { class: "ag-gh" }, g.account ? acct(g.label, accountColor(g.account)) : g.project ? ptag(g.label, projColor(g.path || g.label)) : h("b", null, g.label), h("span", { class: "tag" }, String(g.agents.length))));
      for (const a of g.agents) rows.push(agentRow(a, st));
    }
    content.append(card(rows, { cls: "ags" }));
  }

  // ---- Terminals tab: one row per terminal (id, folder, account, up for, state) with Open, Take over and Kill; the processes outside Byx with "Kill outside terminals…"
  function drawTerminals(st) {
    const info = st.terms;
    if (info.available === false) content.append(banner("err", "Terminals are not available on this machine.", info.reason || "Terminal support is not installed."));
    const orphans = info.orphans || [];
    if (orphans.length) content.append(card([h("div", { class: "li fl-orph" }, h("div", { class: "li-t" }, h("b", null, orphans.length + " terminal session" + (orphans.length === 1 ? "" : "s") + " with no chat"),
      h("small", null, ...byxText("Still running in Byx's tmux, but no terminal here owns " + (orphans.length === 1 ? "it" : "them") + ". Stop ends the session and everything it started.")))),
      ...orphans.map((o) => item(h("span", { class: "mono" }, o.name + (o.pid ? " · pid " + o.pid : "")), "", fk(armedButton({ label: "Stop", confirmLabel: "Press again to stop", variant: "danger", arms, armKey: "orphan:" + o.name, onConfirm: async () => { const r = await killOrphan(o.name); say(r && r.ok ? "Stopped " + o.name + "." : (r && r.error) || "Could not stop " + o.name + "."); refreshTerms(); } }), "orphan:" + o.name)))], { list: true }));
    const agents = agentsOf(st), rows = agents.filter((a) => a.source === "terminal"), outside = outsideOf(agents);
    if (!rows.length && !outside.length) { content.append(empty({ title: "No terminals", text: "Terminals you started (Claude Code, GitHub Copilot or OpenAI Codex) appear here, and stay here after a restart so they can be resumed." })); return; }
    const list = rows.map((a) => {
      const t = a.terminal, ps = pillState(a);
      const acts = h("span", { class: "chipsrow fl-acts" }, h("a", { class: "btn", href: "#/sessions/" + encodeURIComponent(a.id) }, "Open"),
        a.outsideInfo && !t.live ? takeOverButton(a, "ghost", "row") : null,
        t.live || a.outsideInfo ? stopButton(a, { label: "Kill", confirmLabel: "Press again to kill", variant: "ghost", at: "row" })
          : [button("Resume", { onClick: () => resumeRow(a.id) }), fk(armedButton({ label: "Remove", confirmLabel: "Press again to remove", variant: "ghost", arms, armKey: "remove:" + a.id, onConfirm: async () => { await terminalAction("remove", a.id); refreshTerms(); } }), "remove:" + a.id)]);
      const li = item([h("span", { class: "mono" }, a.id), " · " + (a.cwd || "~")],
        (a.account || "default") + " · " + (t.live ? (a.started ? "up " + duration(Date.now() - a.started) : "running") : "not running") + " · " + PILL_LABEL[ps] + (a.closedNote ? " · " + a.closedNote : "") + (t.source && t.source !== "ui" ? " · from " + t.source : ""), acts);
      if (ps === "needs") li.classList.add("need");
      return li;
    });
    if (outside.length) list.push(item(byxText(outside.length + " Claude process" + (outside.length === 1 ? "" : "es") + " outside Byx"), byxText("Started from a shell, not by Byx"),
      fk(button("Kill outside terminals…", { variant: "warn", onClick: openKillOutside }), "killout")));
    content.append(card(list, { list: true, cls: "fl-terms" }));
  }

  // ---- Browsers tab: each chat has its own live browser (v2/livebrowser.js, up to three at once), watched in that chat's Web tab. There is no list of open
  // browsers to read, so this shows the running chats, each with the way to its browser (build choice: no made-up picture).
  function drawBrowsers(st) {
    const live = agentsOf(st).filter((a) => a.terminal && a.terminal.live);
    content.append(h("p", { class: "fl-p" }, "Each chat has its own live browser, up to three at once. An agent drives it; you watch it and can take over in the chat's Web tab."));
    if (!live.length) { content.append(empty({ title: "No running chats", text: "A chat's browser can be watched here once the chat is running." })); return; }
    content.append(h("div", { class: "grid3" }, ...live.map((a) => { const p = projectOf(a.cwd, st.projects), ps = pillState(a);
      return card([h("b", null, "Browser for " + a.title), h("div", { class: "chipsrow" }, p ? ptag(p.name, projColor(p.path || p.name)) : tag(baseName(a.cwd) || "Home"), acct(a.account || "default", accountColor(a.account))),
        h("span", { class: "fl-p" }, "Opens in the chat's Web tab"), h("div", { class: "chipsrow" }, pill(PILL_KEY[ps], PILL_LABEL[ps]), h("a", { class: "btn", href: "#/sessions/" + encodeURIComponent(a.id) }, "Open chat"))], { cls: "lc" }); })));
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
    content.append(sec("Synced from devices", accept, tag("Read-only copies")));
    if (sy.accept && !sy.accept.on) content.append(h("p", { class: "fl-p", role: "status" }, "Sync from paired devices is refused now. The records already here stay."));
    if (!sy.devices.length) { content.append(h("p", { class: "fl-p" }, "No device has synced here yet.")); return; }
    for (const d of sy.devices) {
      const recs = recordsOf(sy.records, d.id);
      const del = fk(armedButton({ label: "Delete this device's records", confirmLabel: "Press again to delete", variant: "ghost", arms, armKey: "synced-device:" + d.id, onConfirm: async () => {
        const r = await postJson("/api/v2/synced/delete-device", { deviceId: d.id });
        say(r && r.ok ? "Deleted " + r.records + " synced record" + (r.records === 1 ? "" : "s") + " from " + d.name + "." : (r && r.error) || "Could not delete them."); refreshSynced();
      } }), "sdel:" + d.id);
      const warn = !d.paired || !!d.warn;
      content.append(card([h("div", { class: "ch" }, h("div", null, h("b", null, d.name), h("small", { class: warn ? "w" : "" }, deviceHealth(d))),
        h("span", { class: "chipsrow" }, h("span", { class: "fl-meta" }, recs.length + " record" + (recs.length === 1 ? "" : "s") + " · " + sizeText(d.used) + " of " + sizeText(d.limit) + (d.lastSync ? " · last sync " + ago(d.lastSync) : "")), del)),
        recs.length ? h("div", { class: "list" }, ...recs.map((r) => item(syncedTitle(r), cliName(r.cli) + (r.cwd ? " · " + (baseName(r.cwd) || r.cwd) : "") + (r.ended ? " · closed on the device" : ""),
          h("span", { class: "chipsrow" }, h("span", { class: "fl-meta" }, (relTime(r.lastActiveAt || r.syncedAt) || "") + " · " + sizeText(r.bytes)), h("a", { class: "btn btn--ghost", href: syncedHash(r) }, "Open"),
            fk(armedButton({ label: "Delete", confirmLabel: "Press again", variant: "ghost", arms, armKey: "synced:" + r.deviceId + "/" + r.cli + "/" + r.sid, onConfirm: async () => {
              const x = await postJson("/api/v2/synced/delete", { deviceId: r.deviceId, cli: r.cli, sid: r.sid }); say(x && x.ok ? "Deleted the synced copy of " + syncedTitle(r) + "." : (x && x.error) || "Could not delete it."); refreshSynced();
            } }), "sd:" + r.deviceId + "/" + r.sid)))))
          : h("p", { class: "fl-p" }, "No records from this device.")], { cls: "sdev" + (d.paired ? "" : " sdev--gone") }));
    }
  }

  // this computer's agents, then (Server switching) the Linked Servers' chats; Stop, Stop all and the Terminals and Browsers tabs only ever read the local ones
  const agentsOf = (st) => markReady([...buildAgents({ terminals: st.terms.terminals || [], outside: st.terms.outside || [] }), ...(st.switching ? remoteAgents(st.machines) : [])], (id) => seen.isReady(id));
  function render() {
    if (!last) return;
    const st = last, agents = agentsOf(st);
    const active = document.activeElement, key = active && el.contains(active) ? active.getAttribute("data-fk") || (active.getAttribute("data-value") && active.parentElement ? "seg:" + active.parentElement.getAttribute("aria-label") + ":" + active.getAttribute("data-value") : null) : null;
    const devices = st.mode === "desktop" ? [] : ((st.synced && st.synced.devices) || []).map((d) => ({ ...d, records: recordsOf(st.synced.records, d.id).length }));
    const mc = machineCards({ mode: st.mode, conn: st.conn, capacity: st.terms.capacity, liveCount: agents.filter((a) => a.live && a.source !== "linked").length, servers: st.servers || [], linked: st.switching ? st.machines || [] : [], devices, showAll: allHosts });
    drawHead(st, agents, mc.cards.length + mc.more.n);
    clear(content);
    if (tab === "agents") { drawAgents(st, agents, mc); drawSynced(st); } else if (tab === "terminals") drawTerminals(st); else drawBrowsers(st);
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
