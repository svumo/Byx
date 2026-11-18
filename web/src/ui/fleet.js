// Fleet: every agent that is running or resting on this machine, grouped by project, with a detail drawer.
// Real sources only: GET /api/terminals (Claude Code terminals), GET /api/servers and usage_all. CPU, memory and browsers are not reported by anything today, so they are not shown.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, meter, armedButton, button, segmented, statusDot, modal, staleBadge } from "../components.js";
import { ago, updatedText, usageStatus } from "../lib/usageView.js";
import { refreshUsage } from "../lib/usageRefresh.js";
import { relTime, duration, projectOf, baseName, accountColor, groupSessions } from "../lib/group.js";
import { buildAgents, groupAgents, fleetCounts, filterAgents, filterCounts, FLEET_STATES, sharedSummary, accountStrip, accountRows, STATUS_LABEL } from "../lib/fleet.js";
import { terminalAction, checkServer, loadServerDetail } from "../lib/data.js";
import { sharedReauth } from "./reauth.js";
import { serverState } from "../lib/servers.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const TABS = [["agents", "Agents"], ["terminals", "Terminals"], ["browsers", "Browsers"], ["accounts", "Accounts"]];

export function untilText(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.round((ms - now) / 1000);
  if (s <= 0) return "resetting";
  const m = Math.round(s / 60); if (m < 60) return "resets in " + m + "m";
  const hr = Math.floor(m / 60); if (hr < 24) return "resets in " + hr + "h " + (m % 60) + "m";
  return "resets in " + Math.round(hr / 24) + "d";
}
const letter = (id) => h("span", { class: "abadge", style: { color: accountColor(id), background: "color-mix(in srgb, " + accountColor(id) + " 20%, transparent)" }, title: id || "account unknown" }, (id || "?")[0]);

// The full story behind a server's dot: what ssh was asked, what it answered, how many checks in a row have failed, and recent changes.
export function showServerDetail(s, refreshLists) {
  const body = h("div", { class: "srvd" }, h("p", { class: "empty-note" }, "Loading…"));
  const stamp = (t) => (t ? new Date(t).toLocaleString() + " (" + relTime(t) + ")" : "never");
  const row = (k, v) => h("div", { class: "srvd-r" }, h("span", { class: "srvd-k" }, k), h("span", { class: "srvd-v" }, v));
  const m = modal({ title: s.alias, body, foot: [button("Check now", { variant: "primary", onClick: () => load(true) }), button("Close", { onClick: () => m.close() })] });
  async function load(recheck) {
    clear(body); body.append(h("p", { class: "empty-note" }, recheck ? "Checking…" : "Loading…"));
    if (recheck) await checkServer(s.alias);
    const d = await loadServerDetail(s.alias); if (recheck && refreshLists) refreshLists();
    clear(body);
    if (!d || !d.ok) { body.append(h("p", { class: "srvd-bad" }, "Could not load the details" + (d && d.error ? ": " + d.error : "") + ".")); return; }
    const st = d.status, v = serverState({ status: st }), sv = d.server;
    body.append(h("p", { class: "srvd-head" }, statusDot(v.ok ? "running" : v.tried ? "failed" : "idle", v.label), " ", h("b", null, v.ok ? "Reachable" : v.tried ? (st.state === "error" ? "Connected, but the check failed" : "Not reachable") : "Not checked yet")));
    if (!st) { body.append(h("p", { class: "empty-note" }, "The background check has not finished for this server yet. Press Check now.")); return; }
    if (st.error) body.append(h("p", { class: "srvd-err" }, st.error));
    if (d.hint) body.append(h("p", { class: "srvd-hint" }, d.hint));
    put(body, row("Server", (sv.user ? sv.user + "@" : "") + sv.host + (sv.port && sv.port !== 22 ? ":" + sv.port : "") + (sv.proxied ? " (via a jump host)" : "") + (sv.key ? " · key " + sv.key : "")),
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

export function createFleet({ ws, getState, nav, refreshTerms, refreshLists }) {
  let tab = ls.get("pi.v2.fleet.tab", "agents"), mode = ls.get("pi.v2.fleet.mode", "project"), sel = null, drawerOpen = false;
  let stateFilter = ls.get("pi.v2.fleet.state", "all"), accountFilter = ls.get("pi.v2.fleet.account", "all");
  if (!FLEET_STATES.some(([id]) => id === stateFilter)) stateFilter = "all";
  const setState = (v) => { stateFilter = v; ls.set("pi.v2.fleet.state", v); render(); };
  const setAccount = (v) => { accountFilter = v; ls.set("pi.v2.fleet.account", v); render(); };
  if (!TABS.some((t) => t[0] === tab)) tab = "agents";
  const head = h("header", { class: "page-head" });
  const tabsEl = h("div", { class: "tabs", role: "tablist" });
  const content = h("div", { class: "fl-content" });
  const drawer = h("aside", { class: "fl-drawer", "aria-label": "Agent details", hidden: true });
  const msg = h("div", { class: "fl-msg", role: "status", hidden: true });
  const el = h("section", { class: "page fleet", "aria-label": "Fleet" }, head, tabsEl, msg, h("div", { class: "fl-body" }, content, drawer));
  let last = null, msgTimer = 0;
  const say = (text) => { msg.textContent = text; msg.hidden = !text; clearTimeout(msgTimer); if (text) msgTimer = setTimeout(() => say(""), 6000); };
  const kindLabel = (a) => (a.outsideInfo ? "Outside pi-web" : a.source === "terminal" ? "Claude Code" : "pi");
  // Stop and Resume belong to terminals pi-web runs. A conversation open in a terminal outside pi-web cannot be stopped from here, and resuming it would put a second process on it.
  const outsideNote = (a) => (a.outsideInfo ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, "Running outside pi-web"),
    h("span", null, "This conversation is open in a Claude Code terminal on this computer" + (a.outsideInfo.pid ? " (pid " + a.outsideInfo.pid + ")" : "") + ". Close it there and it can be resumed here.")) : null);

  // The server refuses a resume while the conversation is open outside pi-web (or on any other failure): say why instead of doing nothing.
  async function resumeRow(id) { const r = await terminalAction("resume", id); if (r && r.ok === false) say(r.error || "Could not resume this terminal."); refreshTerms(); }

  const menuBtn = () => h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20));

  function drawHead(st, agents) {
    const c = fleetCounts(agents);
    clear(head);
    put(head, menuBtn(),
      h("div", { class: "page-title" }, h("b", null, "Fleet"), h("span", null, "This computer · " + c.all + " agent" + (c.all === 1 ? "" : "s") + " · " + c.running + " running" + (c.needs ? " · " + c.needs + " need you" : ""))),
      h("span", { class: "grow" }),
      h("div", { class: "ustrip", "aria-label": "Usage per account" }, ...accountStrip(st).map((a) =>
        h("div", { class: "ustrip-i" + (usageStatus(a.row).level !== "ok" ? " ustrip-i--" + usageStatus(a.row).level : ""), title: (a.known ? a.id + " " + a.pct + "% of the " + a.win + " limit" + (a.resetAt ? ", " + untilText(a.resetAt) : "") : a.id + ": no usage reported") + (usageStatus(a.row).level !== "ok" ? " · " + usageStatus(a.row).label + ": " + usageStatus(a.row).reason : "") }, letter(a.id),
          h("div", { class: "ustrip-m" }, a.known ? meter(a.pct, { small: true }) : h("span", { class: "meter meter--sm" }), h("small", null, (a.known ? a.pct + "% · " + a.win : usageStatus(a.row).level === "signedout" ? "signed out" : "no data") + (a.known && usageStatus(a.row).level !== "ok" ? " !" : "")))))),
      h("a", { class: "btn btn--primary", href: "#/new" }, icon("plus", 15), "New session"));
  }

  function drawTabs(st, agents) {
    clear(tabsEl);
    const counts = { agents: agents.length, terminals: (st.terms.terminals || []).length, browsers: "", accounts: "" };
    for (const [id, label] of TABS) tabsEl.append(h("button", { type: "button", role: "tab", class: "tab" + (tab === id ? " on" : ""), "aria-selected": String(tab === id), onClick: () => { tab = id; ls.set("pi.v2.fleet.tab", id); if (id === "terminals" || id === "accounts") refreshTerms(); render(); } }, label, counts[id] !== "" ? h("span", { class: "tab-n" }, String(counts[id])) : null));
    tabsEl.append(h("span", { class: "grow" }));
    if (tab === "agents") tabsEl.append(segmented({ options: [{ value: "project", label: "By project" }, { value: "account", label: "By account" }, { value: "table", label: "Table" }], value: mode, onChange: (v) => { mode = v; ls.set("pi.v2.fleet.mode", v); render(); } }));
  }

  // ---- servers strip
  function serversStrip(st) {
    const wrap = h("div", { class: "srvstrip" }, h("span", { class: "sec-title" }, "Servers"));
    const liveOn = stateFilter === "live";
    wrap.append(chip({ label: "This computer", dot: st.conn === "open" ? "var(--live)" : "var(--rest)", mono: String(agentsOf(st).filter((a) => a.live).length) + " live", on: liveOn, title: liveOn ? "Showing live agents only. Click to show all" : "Click to show live agents only", onClick: () => setState(liveOn ? "all" : "live") }));
    for (const s of st.servers) {
      const { ok, tried, label, at } = serverState(s);
      const c = chip({ label: s.alias, dot: ok ? "var(--live)" : tried ? "var(--err)" : "var(--rest)", onClick: () => showServerDetail(s, refreshLists),
        title: (s.user ? s.user + "@" : "") + s.host + (s.port && s.port !== 22 ? ":" + s.port : "") + " · " + label + (at ? " · checked " + relTime(at) : "") + " · click for the full result" });
      const b = h("button", { class: "linkbtn", type: "button", disabled: !!s.busy, onClick: async (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = "Checking…"; await checkServer(s.alias); refreshLists(); } }, s.busy ? "Checking…" : "Check");
      wrap.append(h("span", { class: "srvitem" }, c, b));
    }
    if (!st.servers.length) wrap.append(h("span", { class: "empty-note" }, "No ssh servers in ~/.ssh/config."));
    return wrap;
  }

  // ---- agents
  function agentCard(a, st) {
    const on = sel === a.key;
    const dotEl = statusDot(a.status, STATUS_LABEL[a.status]);
    return h("button", { type: "button", class: "agent" + (on ? " on" : ""), "aria-pressed": String(on), onClick: () => { sel = on ? null : a.key; drawerOpen = !on; render(); } },
      h("span", { class: "agent-top" }, dotEl, h("span", { class: "agent-name" }, a.title), letter(a.account)),
      h("span", { class: "agent-meta" }, h("span", { class: "st st--" + a.status }, STATUS_LABEL[a.status]), h("span", null, a.model || ""), a.pid ? h("span", { class: "mono" }, String(a.pid)) : null,
        h("span", { class: "grow" }), h("span", null, kindLabel(a))),
      h("span", { class: "agent-chips" }, a.needsInput ? h("span", { class: "needs-line" }, a.needsInput.message || "Waiting for you") : null));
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
    if (!all.length) { content.append(h("div", { class: "empty" }, h("b", null, "No agents yet"), h("p", null, "Start a chat or a terminal and it shows up here."), h("a", { class: "btn btn--primary", href: "#/new" }, "New session"))); return; }
    if (accountFilter !== "all" && !all.some((a) => (a.account || "unknown") === accountFilter)) { accountFilter = "all"; ls.set("pi.v2.fleet.account", "all"); }
    content.append(filterBar(all));
    const agents = filterAgents(all, { state: stateFilter, account: accountFilter });
    if (!agents.length) { content.append(h("div", { class: "empty" }, h("b", null, "No agents match these filters"), button("Show all agents", { onClick: () => { stateFilter = accountFilter = "all"; ls.set("pi.v2.fleet.state", "all"); ls.set("pi.v2.fleet.account", "all"); render(); } }))); return; }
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
        h("div", { class: "fl-gh" }, g.account ? letter(g.account) : h("span", { class: "gi", style: { color: g.project ? "var(--proj)" : "var(--tx3)" } }, icon("folder", 16)), h("b", null, g.name), g.path ? h("span", { class: "mono path" }, g.path) : null, h("span", { class: "grow" }),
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
    const t = a.terminal;                               // a Claude Code terminal row (the pi chats are read-only history in the sidebar), or null for a session running outside pi-web
    if (t) put(actions, h("a", { class: "btn btn--primary grow", href: "#/sessions/" + encodeURIComponent(a.id) }, "Open chat"),
      t.live ? armedButton({ label: "Stop", confirmLabel: "Confirm stop", onConfirm: async () => { await terminalAction("kill", a.id); refreshTerms(); } })
        : a.outsideInfo ? null : button("Resume", { variant: "primary", onClick: () => resumeRow(a.id) }));
    const tile = (k, v) => h("div", { class: "tile" }, h("span", null, k), h("b", null, v));
    put(drawer,
      h("div", { class: "fd-head" }, statusDot(a.status), h("div", { class: "fd-title" }, h("b", null, a.title), h("span", { class: "st st--" + a.status }, STATUS_LABEL[a.status] + (a.pid ? " · PID " + a.pid : "") + (up ? " · up " + up : ""))),
        h("button", { class: "iconbtn", type: "button", "aria-label": "Close details", onClick: () => { drawerOpen = false; render(); } }, icon("x", 16))),
      actions,
      h("div", { class: "tiles" }, tile("Account", a.account ? [letter(a.account), " ", a.account + (a.accountKnown ? "" : " (unconfirmed)")] : "unknown"),
        ...(a.source === "outside" ? [tile("Kind", "Claude Code, outside pi-web"), tile("Folder", proj ? proj.name : baseName(a.cwd) || "Home"), tile("Started", relTime(a.started) || "")]
          : [tile("Model", a.model || "default"), tile(a.kind === "claude" ? "Permission mode" : "Mode", a.mode || ""), tile("Kind", a.source === "terminal" ? "Claude Code terminal" : a.session && a.session.term ? "pi in a terminal" : "pi session"),
            tile("Folder", proj ? proj.name : baseName(a.cwd) || "Home"), tile(a.kind === "claude" ? "Turns" : "Last active", a.kind === "claude" ? String(a.turns || 0) : relTime(a.lastAt) || "")])),
      outsideNote(a),
      a.needsInput ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, "Waiting for you"), h("span", null, a.needsInput.message || "A permission prompt is open in this terminal.")) : null,
      a.error ? h("div", { class: "fd-note fd-note--err" }, h("b", null, "Last error"), h("span", null, String(a.error).slice(0, 300))) : null,
      a.source === "outside" ? null : attachedSection());
  }
  // A terminal's attachments are managed from its own chat (the + Attach in the right panel); this drawer only points there.
  function attachedSection() {
    return h("div", { class: "fd-attached" }, h("div", { class: "fd-ah" }, h("b", null, "Attached to this agent")),
      h("p", { class: "fd-p" }, "Skills, workflows and memory are attached from the chat's own panel. Open the chat to see and change them."));
  }

  // ---- terminals tab
  function drawTerminals(st) {
    clear(content);
    const info = st.terms;
    if (info.available === false) content.append(h("div", { class: "banner banner--err" }, h("b", null, "Terminals are not available on this machine."), h("span", null, info.reason || "Terminal support is not installed.")));
    const list = info.terminals || [];
    if (!list.length) { content.append(h("div", { class: "empty" }, h("b", null, "No terminals"), h("p", null, "Claude Code terminals started by you or by a workflow appear here, and stay here after a restart so they can be resumed."))); return; }
    const rows = agentsOf(st).filter((a) => a.source === "terminal");
    content.append(h("div", { class: "table" }, h("div", { class: "trow thead trow--term" }, h("span", { class: "dot" }), h("span", { class: "trow-t" }, "Terminal"), h("span", { class: "trow-c" }, "Account"), h("span", { class: "trow-c" }, "State"), h("span", { class: "trow-c" }, "Mode"), h("span", { class: "trow-c" }, "PID"), h("span", { class: "trow-c" }, "Turns"), h("span", { class: "trow-a" })),
      ...rows.map((a) => {
        const t = a.terminal, p = projectOf(a.cwd, st.projects);
        return h("div", { class: "trow trow--term" + (a.status === "needs" ? " needs" : "") },
          statusDot(a.status, STATUS_LABEL[a.status]),
          h("span", { class: "trow-t" }, h("b", null, a.title), h("small", null, (p ? p.name : baseName(a.cwd)) + (t.source && t.source !== "ui" ? " · from " + t.source : "") + (a.needsInput ? " · " + (a.needsInput.message || "needs you") : ""))),
          h("span", { class: "trow-c" }, letter(a.account), a.account || "default"), h("span", { class: "trow-c st st--" + a.status }, STATUS_LABEL[a.status]), h("span", { class: "trow-c" }, a.mode), h("span", { class: "trow-c mono" }, a.pid ? String(a.pid) : ""), h("span", { class: "trow-c" }, String(a.turns || 0)),
          h("span", { class: "trow-a" }, t.live ? armedButton({ label: "Stop", confirmLabel: "Confirm", onConfirm: async () => { await terminalAction("kill", a.id); refreshTerms(); } })
            : [a.outsideInfo ? h("span", { class: "empty-note", title: "Close it in that terminal first" }, "Running outside pi-web") : button("Resume", { onClick: () => resumeRow(a.id) }), armedButton({ label: "Remove", confirmLabel: "Confirm", variant: "ghost", onConfirm: async () => { await terminalAction("remove", a.id); refreshTerms(); } })]));
      })));
  }

  // ---- browsers / accounts
  function drawBrowsers() {
    clear(content);
    content.append(h("div", { class: "empty" }, h("b", null, "No browsers reported"), h("p", null, "Browsers an agent opens are not reported to the server yet, so there is nothing real to list here. They will appear once that exists."), h("p", { class: "fd-p" }, "Until then, browser checks run in the agent's own chat.")));
  }
  // ---- re-auth: one implementation (ui/reauth.js) shared with the terminal chat.
  const reauth = sharedReauth({ getState, refreshTerms, render: () => render() });
  const reauthBlock = (st, acct) => reauth.block(st, acct);

  function drawAccounts(st) {
    clear(content);
    const rows = accountRows(st.terms, st);
    const bar = h("div", { class: "acc-bar" },
      button(st.usageBusy ? "Refreshing" : "Refresh", { icon: "refresh", disabled: !!st.usageBusy, title: "Ask every account for its usage now (at most once every 15 seconds)", onClick: () => refreshUsage() }),
      h("span", { class: "acc-bar-t", role: "status" }, st.usageNote || (st.usageAt ? "Last polled " + ago(st.usageAt) + ". The numbers also refresh by themselves about once a minute." : "Waiting for the first poll.")));
    if (!rows.length) { content.append(bar, h("div", { class: "empty" }, h("b", null, "No account information yet"), h("p", null, "Sign-in status comes from the Claude Code terminal support; usage comes from the usage poller."))); return; }
    content.append(bar, h("div", { class: "acc-grid" }, ...rows.map((r) => {
      // The server's usage row decides when it has one (working numbers from the API prove the login is fine); the terminal's `claude auth status` decides when there is no row.
      const u = r.usage, row = u && u.row, stat = usageStatus(row), signedOut = row ? stat.level === "signedout" : r.loggedIn === false;
      const signed = r.loggedIn === true || (row && !signedOut) ? "Signed in" : "Sign-in status unknown";
      return h("div", { class: "acc-card" + (signedOut ? " acc-card--signedout" : stat.level !== "ok" ? " acc-card--" + stat.level : "") },
        h("div", { class: "acc-h" }, letter(r.id), h("b", null, r.id), h("span", { class: "grow" }), signedOut ? (staleBadge(row) || h("span", { class: "ubadge ubadge--signedout" }, "Signed out")) : staleBadge(row), signedOut ? null : h("span", { class: "st " + (r.loggedIn === true || row ? "st--running" : "st--idle") }, signed)),
        signedOut ? h("div", { class: "fd-note fd-note--err" }, h("b", null, "Signed out"), h("span", null, String((row && row.error) || "Not signed in on this machine.").replace(/^Signed out:?\s*/i, "")), reauthBlock(st, r.id)) : null,
        stat.level === "stale" ? h("div", { class: "fd-note fd-note--needs" }, h("b", null, "Stale numbers"), h("span", null, stat.reason || "These numbers may be out of date.")) : null,
        r.email ? h("div", { class: "kv" }, h("span", null, "Login"), h("b", null, r.email)) : null,
        r.expiresAt ? h("div", { class: "kv" }, h("span", null, "Login expires"), h("b", null, new Date(r.expiresAt).toLocaleDateString())) : null,
        u && u.pct != null ? h("div", { class: "acc-u" }, h("span", null, u.win === "7d" ? "7-day limit" : "5-hour limit"), meter(u.pct), h("b", null, u.pct + "%"), u.resetAt ? h("small", null, untilText(u.resetAt)) : null) : h("div", { class: "empty-note" }, "No usage numbers."),
        u && u.pct7d != null ? h("div", { class: "acc-u" }, h("span", null, "7-day limit"), meter(u.pct7d), h("b", null, u.pct7d + "%"), u.resetAt7d ? h("small", null, untilText(u.resetAt7d)) : null) : null,
        row ? h("div", { class: "acc-upd" + (stat.level !== "ok" ? " acc-upd--warn" : "") }, updatedText(row)) : null,
        r.error ? h("div", { class: "fd-note fd-note--err" }, h("span", null, String(r.error).slice(0, 200))) : null);
    })));
  }

  const agentsOf = (st) => buildAgents({ terminals: st.terms.terminals || [], outside: st.terms.outside || [] });
  function render() {
    if (!last) return;
    const st = last, agents = agentsOf(st);
    if (sel && !agents.some((a) => a.key === sel)) { sel = null; drawerOpen = false; }
    drawHead(st, agents); drawTabs(st, agents);
    if (tab === "agents") drawAgents(st, agents); else if (tab === "terminals") drawTerminals(st); else if (tab === "browsers") drawBrowsers(); else drawAccounts(st);
    drawDrawer(st, agents);
  }
  // While you type the sign-in code a redraw would throw the cursor away: keep the page as it is until the field loses focus.
  const typing = () => { const a = document.activeElement; return !!a && a.tagName === "INPUT" && content.contains(a); };
  return { el, update(st) { last = st; if (tab === "accounts" && typing()) return; render(); } };
}
