// Fleet: every agent that is running or resting on this machine, grouped by project, with a detail drawer.
// Real sources only: GET /api/terminals (Claude Code terminals) and GET /api/servers. CPU, memory and browsers are not reported by anything today, so they are not shown.
import { byxText } from "../lib/brand.js";
import { projColor } from "../lib/projColor.js";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, armedButton, button, segmented, statusDot, modal, menuButton, switchEl } from "../components.js";
import { createArms } from "../lib/armed.js";
import { relTime, duration, projectOf, baseName, accountColor, groupSessions } from "../lib/group.js";
import { buildAgents, groupAgents, fleetCounts, filterAgents, filterCounts, FLEET_STATES, syncFleetFilters, sharedSummary, STATUS_LABEL, stopTarget, liveSet, stopAllMessage, capacityText, closedWhy } from "../lib/fleet.js";
import { terminalAction, takeOverTerminal, killOutsideTerminal, killAllLive, killOrphan, checkServer, loadServerDetail } from "../lib/data.js";
import { serverState } from "../lib/servers.js";
import { accountKind, toolFull } from "../lib/accounts.js";
import { openAddServer } from "./addServer.js";
import { syncedHash, syncedTitle, cliName, sizeText, deviceHealth, recordsOf } from "../lib/syncedChats.js";
import { postJson } from "../lib/socket.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const TABS = [["agents", "Agents"], ["terminals", "Terminals"]];

const letter = (id) => h("span", { class: "abadge", style: { color: accountColor(id), background: "color-mix(in srgb, " + accountColor(id) + " 20%, transparent)" }, title: id || "account unknown" }, (id || "?")[0]);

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
  let tab = ls.get("byx.v2.fleet.tab", "agents"), mode = ls.get("byx.v2.fleet.mode", "project"), sel = null, drawerOpen = false;
  let stateFilter = ls.get("byx.v2.fleet.state", "all"), accountFilter = ls.get("byx.v2.fleet.account", "all");
  if (!FLEET_STATES.some(([id]) => id === stateFilter)) stateFilter = "all";
  const setState = (v) => { stateFilter = v; ls.set("byx.v2.fleet.state", v); render(); };
  const setAccount = (v) => { accountFilter = v; ls.set("byx.v2.fleet.account", v); render(); };
  if (!TABS.some((t) => t[0] === tab)) tab = "agents";
  const head = h("header", { class: "page-head" });
  const tabsEl = h("div", { class: "tabs", role: "tablist" });
  const content = h("div", { class: "fl-content" });
  const drawer = h("aside", { class: "fl-drawer", "aria-label": "Agent details", hidden: true });
  const msg = h("div", { class: "fl-msg", role: "status", hidden: true });
  const el = h("section", { class: "page fleet", "aria-label": "Fleet" }, head, tabsEl, msg, h("div", { class: "fl-body" }, content, drawer));
  let last = null, msgTimer = 0;
  // Every Stop, Remove and Take over here is a two-press button, and this page is rebuilt on every terminals update: their armed state lives in arms, keyed by
  // where the button is and what it acts on (a terminal id, an outside conversation, an orphan session), so a redraw between the two presses keeps it armed.
  const arms = createArms();
  const targetKey = (a) => { const tg = stopTarget(a); return tg ? (tg.kind === "outside" ? "outside:" + tg.sid : "terminal:" + tg.id) : "agent:" + a.key; };
  const say = (text) => { msg.replaceChildren(...byxText(text || "")); msg.hidden = !text; clearTimeout(msgTimer); if (text) msgTimer = setTimeout(() => say(""), 6000); };
  const kindLabel = (a) => (a.outsideInfo ? byxText("Outside Byx") : a.source === "terminal" ? toolFull(accountKind(a.account)) : "Earlier");
  // Stop and Resume belong to terminals Byx runs. A plain resume of a conversation open outside Byx is refused (two processes on one conversation); "Take over" is the explicit way:
  // the server closes that process (only the one it reported for this conversation) and continues the conversation here.
  async function takeOver(a) {
    say("Closing the other Claude Code process…");
    const r = await takeOverTerminal(a);
    if (r && r.ok && r.terminal && r.terminal.id) { say(""); location.hash = "#/sessions/" + encodeURIComponent(r.terminal.id); return; }
    say((r && r.error) || "Could not take it over."); refreshTerms();
  }
  // Stop: a terminal Byx runs is stopped by its id; a Claude Code process running outside Byx is closed by its conversation id (the server closes only the process it reports for that
  // conversation). Either way the lists are refreshed and the outcome (or the server's error) is said.
  async function stopAgent(a) {
    const tg = stopTarget(a); if (!tg) { say("Nothing live to stop."); return; }
    say("Stopping " + a.title + "…");
    const r = tg.kind === "outside" ? await killOutsideTerminal(tg.sid) : await terminalAction("kill", tg.id);
    if (r && r.ok) say("Stopped " + a.title + (tg.kind === "outside" ? ", which was running outside this console." : "."));
    else say((r && r.error) || "Could not stop " + a.title + ".");
    refreshTerms();
  }
  const stopButton = (a, { label = "Stop", confirmLabel = "Confirm stop", variant, at } = {}) => (stopTarget(a) ? armedButton({ label, confirmLabel, variant, arms, armKey: "stop:" + at + ":" + targetKey(a), onConfirm: () => stopAgent(a) }) : null);
  // Stop all live: one confirm that lists what closes (the terminals Byx runs, and the sessions running outside Byx, which can be left out with the tick).
  function openStopAll() {
    const set = liveSet(agentsOf(last));
    if (!set.total) { say("Nothing is live."); return; }
    const names = (list) => h("ul", { class: "sa-list" }, ...list.slice(0, 12).map((a) => h("li", null, h("b", null, a.title), a.account ? " · " + a.account : "")), list.length > 12 ? h("li", { class: "empty-note" }, "and " + (list.length - 12) + " more") : null);
    const tick = set.outside.length ? h("input", { type: "checkbox", id: "sa-outside", checked: true }) : null;
    const go = button("", { variant: "danger", onClick: async () => { go.disabled = true; const withOutside = !!(tick && tick.checked); m.close(); say("Stopping…"); say(stopAllMessage(await killAllLive({ outside: withOutside }))); refreshTerms(); } });
    const sync = () => { const n = set.terminals.length + (tick && tick.checked ? set.outside.length : 0); go.textContent = "Stop " + n + " now"; go.disabled = n === 0; };
    if (tick) tick.addEventListener("change", sync);
    const m = modal({ title: "Stop all live (" + set.total + ")", body: h("div", { class: "sa" },
      h("p", null, ...byxText("This closes every live agent listed here. A stopped Byx terminal can be resumed later; a session running outside Byx is closed in its own window, and anything typed there but not sent is lost.")),
      set.terminals.length ? [h("h3", { class: "srvd-h" }, ...byxText("Running in Byx (" + set.terminals.length + ")")), names(set.terminals)] : null,
      set.outside.length ? [h("h3", { class: "srvd-h" }, ...byxText("Running outside Byx (" + set.outside.length + ")")), names(set.outside),
        h("label", { class: "sa-tick", for: "sa-outside" }, tick, ...byxText(" Also close the " + set.outside.length + " running outside Byx"))] : null),
      foot: [button("Cancel", { onClick: () => m.close() }), go] });
    sync();
  }
  const takeOverButton = (a, variant = "primary", at = "drawer") => armedButton({ label: "Take over here", confirmLabel: "Close it and take over", variant, arms, armKey: "takeover:" + at + ":" + a.key, onConfirm: () => takeOver(a) });
  const outsideNote = (a) => (a.outsideInfo ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, ...byxText("Running outside Byx")),
    h("span", null, "This conversation is open in a Claude Code terminal on this computer" + (a.outsideInfo.pid ? " (pid " + a.outsideInfo.pid + ")" : "") + ". Take over closes that process and carries on the same conversation here, with its whole history. Anything typed there but not sent is lost."),
    takeOverButton(a, "primary", "note")) : null);

  // The server refuses a resume while the conversation is open outside Byx (or on any other failure): say why instead of doing nothing.
  async function resumeRow(id) { const r = await terminalAction("resume", id); if (r && r.ok === false) say(r.error || "Could not resume this terminal."); refreshTerms(); }

  const menuBtn = () => menuButton();

  function drawHead(st, agents) {
    const c = fleetCounts(agents);
    clear(head);
    put(head, menuBtn(),
      h("div", { class: "page-title" }, h("b", null, "Fleet"), h("span", null, "This computer · " + c.all + " agent" + (c.all === 1 ? "" : "s") + " · " + (capacityText(st.terms.capacity) || c.running + " running") + (c.needs ? " · " + c.needs + " need you" : ""))),      // "2 of 4 running": the terminals' processes against the server's cap
      h("span", { class: "grow" }),
      liveSet(agents).total ? button("Stop all live (" + liveSet(agents).total + ")", { variant: "danger", title: "Stop every live agent, with a list to confirm", onClick: openStopAll }) : null,
      h("a", { class: "btn btn--primary pg-new", href: "#/new", onClick: (e) => { e.preventDefault(); location.hash = "#/new?fresh=" + Date.now().toString(36); } }, icon("plus", 15), "New session"));      // hidden while the sidebar (which has its own) is on screen: shell.css .pg-new
  }

  function drawTabs(st, agents) {
    clear(tabsEl);
    const counts = { agents: agents.length, terminals: (st.terms.terminals || []).length };
    for (const [id, label] of TABS) tabsEl.append(h("button", { type: "button", role: "tab", class: "tab" + (tab === id ? " on" : ""), "aria-selected": String(tab === id), onClick: () => { tab = id; ls.set("byx.v2.fleet.tab", id); if (id === "terminals") refreshTerms(); render(); } }, label, counts[id] !== "" ? h("span", { class: "tab-n" }, String(counts[id])) : null));
    tabsEl.append(h("span", { class: "grow" }));
    if (tab === "agents") tabsEl.append(segmented({ options: [{ value: "project", label: "By project" }, { value: "account", label: "By account" }, { value: "table", label: "Table" }], value: mode, onChange: (v) => { mode = v; ls.set("byx.v2.fleet.mode", v); render(); } }));
  }

  // ---- servers strip
  function serversStrip(st) {
    const wrap = h("div", { class: "srvstrip" }, h("span", { class: "sec-title" }, "SSH hosts"));
    const liveOn = stateFilter === "live";
    wrap.append(chip({ label: "This computer", dot: st.conn === "open" ? "var(--live)" : "var(--rest)", mono: String(agentsOf(st).filter((a) => a.live).length) + " live", on: liveOn, title: liveOn ? "Showing live agents only. Click to show all" : "Click to show live agents only", onClick: () => setState(liveOn ? "all" : "live") }));
    for (const s of st.servers) {
      const { ok, tried, label, at } = serverState(s);
      const c = chip({ label: s.alias, mono: "project" in s ? (s.project ? "folder" : "command") : "", dot: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)", onClick: () => showServerDetail(s, refreshLists),
        title: (s.user ? s.user + "@" : "") + s.host + (s.port && s.port !== 22 ? ":" + s.port : "") + ("project" in s ? (s.project ? " · opens a folder on the host: " + s.project : " · runs its own command on connect") : "") + " · " + label + (at ? " · checked " + relTime(at) : "") + " · click for the full result" });
      const b = h("button", { class: "linkbtn", type: "button", disabled: !!s.busy, onClick: async (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = "Checking…"; await checkServer(s.alias); refreshLists(); } }, s.busy ? "Checking…" : "Check");
      wrap.append(h("span", { class: "srvitem" }, c, b));
    }
    if (!st.servers.length) wrap.append(h("span", { class: "empty-note" }, "No SSH hosts in ~/.ssh/config."), button("Add an SSH host", { onClick: () => openAddServer({ refreshLists }) }));
    return wrap;
  }

  // ---- agents
  function agentCard(a, st) {
    const on = sel === a.key;
    const dotEl = statusDot(a.status, STATUS_LABEL[a.status]);
    const stop = stopButton(a, { confirmLabel: "Confirm", at: "card" });
    const card = h("button", { type: "button", class: "agent" + (on ? " on" : ""), "aria-pressed": String(on), onClick: () => { sel = on ? null : a.key; drawerOpen = !on; render(); } },
      h("span", { class: "agent-top" }, dotEl, h("span", { class: "agent-name" }, a.title), letter(a.account)),
      h("span", { class: "agent-meta" }, h("span", { class: "st st--" + a.status }, STATUS_LABEL[a.status]), h("span", null, a.model || ""), a.pid ? h("span", { class: "mono" }, String(a.pid)) : null,
        h("span", { class: "grow" }), h("span", null, kindLabel(a))),
      h("span", { class: "agent-chips" }, a.needsInput ? h("span", { class: "needs-line" }, a.needsInput.message || "Waiting for you") : null));
    // The card is one button, and a button may not hold another: Stop sits beside it in a wrapper (and stops its clicks there, so it never opens the drawer).
    return h("div", { class: "agent-wrap" + (stop ? " has-stop" : "") }, card, stop ? h("span", { class: "agent-stop", onClick: (e) => e.stopPropagation() }, stop) : null);
  }
  function agentRow(a, st) {
    const on = sel === a.key;
    return h("button", { type: "button", class: "trow" + (on ? " on" : ""), "aria-pressed": String(on), onClick: () => { sel = on ? null : a.key; drawerOpen = !on; render(); } },
      statusDot(a.status, STATUS_LABEL[a.status]), h("span", { class: "trow-t" }, a.title), h("span", { class: "trow-c" }, letter(a.account), a.account || "?"), h("span", { class: "trow-c st st--" + a.status }, STATUS_LABEL[a.status]),
      h("span", { class: "trow-c" }, a.model || ""), h("span", { class: "trow-c mono" }, a.pid ? String(a.pid) : ""), h("span", { class: "trow-c" }, relTime(a.lastAt)));
  }
  function filterBar(all) {
    const n = filterCounts(all, { state: stateFilter, account: accountFilter });
    const btn = (label, count, on, onClick) => h("button", { type: "button", class: "fchip" + (on ? " on" : ""), "aria-pressed": String(on), onClick }, label, h("span", { class: "fl-n" }, String(count)));
    return h("div", { class: "fl-filters", role: "group", "aria-label": "Filter agents" },
      h("div", { class: "fl-frow" }, ...FLEET_STATES.map(([id, label]) => btn(label, n.states[id], stateFilter === id, () => setState(id)))),
      h("div", { class: "fl-frow" }, btn("All accounts", n.accounts.all, accountFilter === "all", () => setAccount("all")),
        ...Object.keys(n.accounts).filter((k) => k !== "all").sort().map((k) => btn(k, n.accounts[k], accountFilter === k, () => setAccount(k)))));
  }
  function drawAgents(st, all) {
    clear(content); content.append(serversStrip(st));
    if (!all.length) { content.append(h("div", { class: "empty" }, h("b", null, "No agents yet"), h("p", null, "Start a chat or a terminal and it shows up here."), h("a", { class: "btn btn--primary", href: "#/new", onClick: (e) => { e.preventDefault(); location.hash = "#/new?fresh=" + Date.now().toString(36); } }, "New session"))); return; }
    if (accountFilter !== "all" && !all.some((a) => (a.account || "unknown") === accountFilter)) { accountFilter = "all"; ls.set("byx.v2.fleet.account", "all"); }
    content.append(filterBar(all));
    const agents = filterAgents(all, { state: stateFilter, account: accountFilter });
    if (!agents.length) { content.append(h("div", { class: "empty" }, h("b", null, "No agents match these filters"), button("Show all agents", { onClick: () => { stateFilter = accountFilter = "all"; ls.set("byx.v2.fleet.state", "all"); ls.set("byx.v2.fleet.account", "all"); render(); } }))); return; }
    if (mode === "table") {
      const rows = agents.slice().sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
      content.append(h("div", { class: "table" }, h("div", { class: "trow thead" }, h("span", { class: "dot" }), h("span", { class: "trow-t" }, "Agent"), h("span", { class: "trow-c" }, "Account"), h("span", { class: "trow-c" }, "State"), h("span", { class: "trow-c" }, "Model"), h("span", { class: "trow-c" }, "PID"), h("span", { class: "trow-c" }, "Last active")), ...rows.map((a) => agentRow(a, st))));
      return;
    }
    let groups;
    if (mode === "account") {
      const by = new Map();
      for (const a of agents) { const k = a.account || "unknown"; if (!by.has(k)) by.set(k, { key: k, name: k, path: "", project: false, account: k, agents: [] }); by.get(k).agents.push(a); }
      groups = [...by.values()].sort((a, b) => b.agents.length - a.agents.length);
    } else {
      const g = groupAgents(agents, st.projects); groups = [...g.groups, ...g.others];
    }
    for (const g of groups) {
      content.append(h("section", { class: "fl-group" },
        h("div", { class: "fl-gh" }, g.account ? letter(g.account) : h("span", { class: "gi", style: { color: g.project ? projColor(g.path || g.name) : "var(--tx3)" } }, icon("folder", 16)), h("b", null, g.name), g.path ? h("span", { class: "mono path" }, g.path) : null, h("span", { class: "grow" }),
          g.project ? h("span", { class: "shared" }, sharedSummary(st.attach, g.name)) : null),
        h("div", { class: "fl-grid" }, ...g.agents.map((a) => agentCard(a, st)))));
    }
  }

  // ---- drawer
  function drawDrawer(st, agents) {
    const a = agents.find((x) => x.key === sel);
    drawer.hidden = !a || !drawerOpen; el.classList.toggle("fl--drawer", !!a && drawerOpen);
    if (!a || !drawerOpen) return;
    clear(drawer);
    const proj = projectOf(a.cwd, st.projects), up = a.started ? duration(Date.now() - a.started) : "";
    const actions = h("div", { class: "fd-actions" });
    const t = a.terminal;                               // a Claude Code terminal row (the earlier chats are read-only history in the sidebar), or null for a session running outside Byx
    if (t) put(actions, h("a", { class: "btn btn--primary grow", href: "#/sessions/" + encodeURIComponent(a.id) }, "Open chat"),
      t.live ? stopButton(a, { at: "drawer" }) : a.outsideInfo ? [takeOverButton(a, "primary", "drawer"), stopButton(a, { at: "drawer" })] : button("Resume", { variant: "primary", onClick: () => resumeRow(a.id) }));
    else put(actions, stopButton(a, { at: "drawer" }));                   // a session outside Byx with no row: Stop closes it; Take over (in the note below) closes it and carries the conversation on here
    const tile = (k, v) => h("div", { class: "tile" }, h("span", null, k), h("b", null, v));
    put(drawer,
      h("div", { class: "fd-head" }, statusDot(a.status), h("div", { class: "fd-title" }, h("b", null, a.title), h("span", { class: "st st--" + a.status }, STATUS_LABEL[a.status] + (a.pid ? " · PID " + a.pid : "") + (up ? " · up " + up : ""))),
        h("button", { class: "iconbtn", type: "button", "aria-label": "Close details", onClick: () => { drawerOpen = false; render(); } }, icon("x", 16))),
      actions,
      h("div", { class: "tiles" }, tile("Account", a.account ? [letter(a.account), " ", a.account + (a.accountKnown ? "" : " (unconfirmed)")] : "unknown"),
        ...(a.source === "outside" ? [tile("Kind", byxText("Claude Code, outside Byx")), tile("Folder", proj ? proj.name : baseName(a.cwd) || "Home"), tile("Started", relTime(a.started) || "")]
          : [tile("Model", a.model || "default"), tile(a.kind === "claude" ? "Permission mode" : "Mode", a.mode || ""), tile("Kind", a.source === "terminal" ? toolFull(accountKind(a.account)) + " terminal" : a.session && a.session.term ? "terminal" : "earlier session"),
            tile("Folder", proj ? proj.name : baseName(a.cwd) || "Home"), tile(a.kind === "claude" ? "Turns" : "Last active", a.kind === "claude" ? String(a.turns || 0) : relTime(a.lastAt) || "")])),
      outsideNote(a),
      a.needsInput ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, "Waiting for you"), h("span", null, a.needsInput.message || "A permission prompt is open in this terminal.")) : null,
      a.closedNote ? h("div", { class: "fd-note" }, h("b", null, ...byxText("Closed by Byx")), h("span", null, ...byxText(closedWhy(t) + ". The conversation is kept: Resume carries it on."))) : null,
      a.memNote ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, "Near its memory limit"), h("span", null, ...byxText(a.memNote))) : null,
      a.error ? h("div", { class: "fd-note fd-note--err" }, h("b", null, "Last error"), h("span", null, String(a.error).slice(0, 300))) : null,
      a.source === "outside" ? null : attachedSection());
  }
  // A terminal's attachments are managed from its own chat (the + Attach in the right panel); this drawer only points there.
  function attachedSection() {
    return h("div", { class: "fd-attached" }, h("div", { class: "fd-ah" }, h("b", null, "Attached to this agent")),
      h("p", { class: "fd-p" }, "Skills are attached from the chat's own panel. Open the chat to see and change them."));
  }

  // ---- terminals tab
  function drawTerminals(st) {
    clear(content);
    const info = st.terms;
    if (info.available === false) content.append(h("div", { class: "banner banner--err" }, h("b", null, "Terminals are not available on this machine."), h("span", null, info.reason || "Terminal support is not installed.")));
    const list = info.terminals || [];
    // tmux sessions of Byx's that no terminal owns (a row removed while it ran, or a crash): listed with Stop, which ends the whole session
    const orphans = info.orphans || [];
    if (orphans.length) content.append(h("div", { class: "banner" }, h("b", null, orphans.length + " terminal session" + (orphans.length === 1 ? "" : "s") + " with no chat"),
      h("span", null, ...byxText("Still running in Byx's tmux, but no terminal here owns " + (orphans.length === 1 ? "it" : "them") + ". Stop ends the session and everything it started.")),
      ...orphans.map((o) => h("span", { class: "srvitem" }, h("span", { class: "mono" }, o.name + (o.pid ? " · PID " + o.pid : "")), armedButton({ label: "Stop", confirmLabel: "Confirm stop", variant: "danger", arms, armKey: "orphan:" + o.name, onConfirm: async () => { const r = await killOrphan(o.name); say(r && r.ok ? "Stopped " + o.name + "." : (r && r.error) || "Could not stop " + o.name + "."); refreshTerms(); } })))));
    if (!list.length) { content.append(h("div", { class: "empty" }, h("b", null, "No terminals"), h("p", null, "Terminals you started (Claude Code, GitHub Copilot or OpenAI Codex) appear here, and stay here after a restart so they can be resumed."))); return; }
    const rows = agentsOf(st).filter((a) => a.source === "terminal");
    content.append(h("div", { class: "table" }, h("div", { class: "trow thead trow--term" }, h("span", { class: "dot" }), h("span", { class: "trow-t" }, "Terminal"), h("span", { class: "trow-c" }, "Account"), h("span", { class: "trow-c" }, "State"), h("span", { class: "trow-c" }, "Mode"), h("span", { class: "trow-c" }, "PID"), h("span", { class: "trow-c" }, "Turns"), h("span", { class: "trow-a" })),
      ...rows.map((a) => {
        const t = a.terminal, p = projectOf(a.cwd, st.projects);
        return h("div", { class: "trow trow--term" + (a.status === "needs" ? " needs" : "") },
          statusDot(a.status, STATUS_LABEL[a.status]),
          h("span", { class: "trow-t" }, h("b", null, a.title), h("small", null, (p ? p.name : baseName(a.cwd)) + (t.source && t.source !== "ui" ? " · from " + t.source : "") + (a.needsInput ? " · " + (a.needsInput.message || "needs you") : "") + (a.closedNote ? " · " + a.closedNote : ""))),
          h("span", { class: "trow-c" }, letter(a.account), a.account || "default"), h("span", { class: "trow-c st st--" + a.status }, STATUS_LABEL[a.status]), h("span", { class: "trow-c" }, a.mode), h("span", { class: "trow-c mono" }, a.pid ? String(a.pid) : ""), h("span", { class: "trow-c" }, String(a.turns || 0)),
          h("span", { class: "trow-a" }, t.live ? stopButton(a, { confirmLabel: "Confirm", at: "row" })
            : [a.outsideInfo ? [h("span", { class: "empty-note", title: "Open in a terminal outside this console" }, ...byxText("Running outside Byx")), stopButton(a, { confirmLabel: "Confirm", at: "row" }), takeOverButton(a, "ghost", "row")] : button("Resume", { onClick: () => resumeRow(a.id) }), armedButton({ label: "Remove", confirmLabel: "Confirm", variant: "ghost", arms, armKey: "remove:" + a.id, onConfirm: async () => { await terminalAction("remove", a.id); refreshTerms(); } })]));
      })));
  }

  // ---- Synced from devices (a Server only; v2/synced.js): the read-only records paired Byx Desktops sent, one block per device. Open and Delete only: Sync carries no live
  // state, so there is no Stop, Resume or take-over here. "Delete this device's records" empties it (a device still paired cannot send them back by itself).
  function drawSynced(st) {
    const sy = st.synced || { devices: [], records: [] };
    if (!sy.devices.length && !sy.accept) return;
    // "Accept synced records" (on by default): off refuses every paired device's Sync; what is here stays. With BYX_SYNC set the env decides and the switch only shows it.
    let accept = null;
    if (sy.accept) {
      const sw = switchEl({ checked: sy.accept.on, label: "Accept synced records", onChange: async (v) => {
        const r = await postJson("/api/v2/synced/accept", { on: v });
        say(r && r.ok ? (v ? "Synced records are accepted again." : "Sync from paired devices is refused now. The records already here stay.") : (r && r.error) || "Could not change it."); refreshSynced();
      } });
      if (sy.accept.env) { sw.disabled = true; sw.setAttribute("aria-disabled", "true"); }
      accept = h("label", { class: "fl-accept", title: sy.accept.env ? "BYX_SYNC is set here, so it decides" : "Paired devices may sync their chats here" }, sw, h("span", null, "Accept synced records"));
    }
    const sec = h("section", { class: "fl-group fl-synced", "aria-label": "Synced from devices" },
      h("div", { class: "fl-gh" }, h("span", { class: "gi", style: { color: "var(--tx3)" } }, icon("folder", 16)), h("b", null, "Synced from devices"), h("span", { class: "grow" }), accept, h("span", { class: "shared" }, "Read-only copies")));
    if (!sy.devices.length) sec.append(h("p", { class: "empty-note" }, "No device has synced here yet."));
    for (const d of sy.devices) {
      const recs = recordsOf(sy.records, d.id);
      const del = armedButton({ label: "Delete this device's records", confirmLabel: "Confirm delete", variant: "ghost", arms, armKey: "synced-device:" + d.id, onConfirm: async () => {
        const r = await postJson("/api/v2/synced/delete-device", { deviceId: d.id });
        say(r && r.ok ? "Deleted " + r.records + " synced record" + (r.records === 1 ? "" : "s") + " from " + d.name + "." : (r && r.error) || "Could not delete them."); refreshSynced();
      } });
      sec.append(h("div", { class: "fl-sdev" + (d.paired ? "" : " fl-sdev--gone") },
        h("div", { class: "fl-sdev-h" }, h("b", null, d.name), h("span", { class: "fl-sdev-st" + (d.paired && !d.warn ? "" : " warn") }, deviceHealth(d)), h("span", { class: "grow" }),
          h("span", { class: "fl-sdev-n" }, recs.length + " record" + (recs.length === 1 ? "" : "s") + " · " + sizeText(d.used) + " of " + sizeText(d.limit) + (d.lastSync ? " · last sync " + relTime(d.lastSync) : "")), del),
        recs.length ? h("div", { class: "table" }, ...recs.map((r) => h("div", { class: "trow trow--synced" },
          statusDot("stopped", "Read-only"),
          h("span", { class: "trow-t" }, h("b", null, syncedTitle(r)), h("small", null, cliName(r.cli) + (r.cwd ? " · " + (baseName(r.cwd) || r.cwd) : "") + (r.ended ? " · closed on the device" : ""))),
          h("span", { class: "trow-c" }, relTime(r.lastActiveAt || r.syncedAt) || ""), h("span", { class: "trow-c" }, sizeText(r.bytes)),
          h("span", { class: "trow-a" }, h("a", { class: "btn btn--ghost", href: syncedHash(r) }, "Open"),
            armedButton({ label: "Delete", confirmLabel: "Confirm", variant: "ghost", arms, armKey: "synced:" + r.deviceId + "/" + r.cli + "/" + r.sid, onConfirm: async () => {
              const x = await postJson("/api/v2/synced/delete", { deviceId: r.deviceId, cli: r.cli, sid: r.sid }); say(x && x.ok ? "Deleted the synced copy of " + syncedTitle(r) + "." : (x && x.error) || "Could not delete it."); refreshSynced();
            } })))))
          : h("p", { class: "empty-note" }, "No records from this device.")));
    }
    content.append(sec);
  }

  const agentsOf = (st) => buildAgents({ terminals: st.terms.terminals || [], outside: st.terms.outside || [] });
  function render() {
    if (!last) return;
    const st = last, agents = agentsOf(st);
    if (sel && !agents.some((a) => a.key === sel)) { sel = null; drawerOpen = false; }
    drawHead(st, agents); drawTabs(st, agents);
    if (tab === "agents") { drawAgents(st, agents); drawSynced(st); } else drawTerminals(st);
    drawDrawer(st, agents);
  }
  // Re-read the saved filters on every show (see syncFleetFilters): the sidebar's "N live" badge sets them and then opens this page, which is not rebuilt.
  return { el, update(st) { last = st; ({ state: stateFilter, account: accountFilter } = syncFleetFilters((k) => ls.get(k, null), { state: stateFilter, account: accountFilter })); render(); } };
}
