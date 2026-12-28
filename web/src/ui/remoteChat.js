// A chat on a Linked Server (Server switching, lib/machines.js), as one chat on the page or inside a split window (ui/mux.js).
// Connected: the very chat view this computer's chats use (ui/termView.js: transcript, send and follow-ups, Stop, Resume, the chips, the Terminal tab, uploads), pointed at
// that Server: its engine session (lib/linkedServers.js session: the paired device's ticketed /ws) and a net (lib/net.js) that carries the device's access token. A strip over the
// banners says where it runs, and "Read only" when the Server made this device Read only (the composer and the Terminal's keys are off; the Server refuses changes anyway).
// Not connected: where it runs and the connection banners. Reconnecting: Retry now. Offline: the last copy, dimmed, with Try again. Revoked: Link again (Settings).
// A protocol level this app can't use: what to update. A level that differs but works: a quiet note.
import { linkOf } from "../lib/remoteChoices.js";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, sidebarToggle, banner } from "../components.js";
import { projColor } from "../lib/projColor.js";
import { baseName, accountColor, chatName } from "../lib/group.js";
import { findRemote, reachable, parseRemoteId, remoteId, projectColorOn } from "../lib/machines.js";
import { remoteBanners } from "../lib/termData.js";
import { sessionVia } from "../lib/engineSession.js";
import { proxyNet } from "../lib/net.js";
import { createTermView } from "./termView.js";
import { terminalPanelData } from "../lib/termPanel.js";

/** The neutral location tag (a server icon and the machine's name) on rows, tabs and chat headers. loc: { name, status, reach }. lg: the chat header's larger one. */
export function locTag(loc, lg) {
  const off = !loc.reach;
  return h("span", { class: "loc" + (lg ? " loc--lg" : "") + (off ? " loc--off" : ""), title: "Runs on " + loc.name + (off ? " · " + (loc.status === "revoked" ? "no longer paired" : loc.status === "reconnecting" ? "reconnecting" : "offline") : "") },
    icon("server", lg ? 13 : 11), h("span", { class: "loc-t" }, loc.name));
}

const PILL = { running: ["running", "Running"], needs_you: ["needs", "Needs you"], failed: ["failed", "Failed"], stopped: ["idle", "Stopped"], idle: ["idle", "Idle"] };

/** Why nothing can be changed from here, or "": a device the Server approved as Read only (devices.js SCOPES). @param {{ name: string, access(): string } | null} s */
export const readOnlyText = (s) => (s && s.access() === "read" ? "Read only: " + s.name + " lets this device watch its chats, not change them. To answer from here, link it again and pick Full control when approving it on " + s.name + "." : "");

/**
 * getState: the app's state (st.machines, st.route). compact: inside a split window (the window's bar has the title). onSplit(anchor, id): "Open beside".
 * retry(id): ask the machine's provider to reconnect now. pairAgain(): open Link a Server (Settings); null leaves the button out.
 * sessionOf(machine id): that Server's chats (lib/machines.js session); without one (the dev flag's made-up Servers) a connected chat shows where it runs, as before.
 * nav, onTogglePanel, panelOpen, setStats: as ui/termView.js takes them (a chat id it navigates to is that Server's: it becomes "<machine>~<id>").
 * chatActions(machine id): the actions that Server offers on its chats and may show here (lib/serverPages.js chatActions: its own words), each [{ id, label, run(term) }],
 * drawn in the strip over the banners. The desktop app only; none by default.
 * outboxFor(machine id): that Server's queued follow-ups (lib/outbox.js), sent whichever chat is on screen.
 */
export function createRemoteChat({ getState, compact = false, onSplit = null, retry = () => {}, pairAgain = null, sessionOf = null, nav = (hash) => { location.hash = hash; }, onTogglePanel = () => {}, panelOpen = () => false, setStats = () => {}, chatActions = () => [], outboxFor = null, setLearning = null }) {
  const head = h("header", { class: "chat-head" }), banner_ = h("div", { class: "rchat-banners tbanners" }), body = h("div", { class: "chat-body rchat-body" }), dock = h("div", { class: "dock" });
  const placeholder = h("section", { class: "chat rchat", "aria-label": "Chat on a Linked Server" }, head, banner_, body, dock);
  const el = h("div", { class: "rchat-host" }, placeholder);
  let sig = "", forId = "", curId = "", sessFor = "", live = false, leadSig = "";
  /** @type {any} */ let sess = null;
  /** @type {{ id: string, stats: any } | null} */ let stats = null;

  // ---- the chat view, pointed at the Server this chat runs on
  // One view for every Server this window shows: its session and net are the Server's of the chat on screen (sess), asked for on every call.
  const via = sessionVia(() => sess);
  const net = proxyNet(() => (sess ? sess.net : null));
  const machineOfCur = () => { const p = parseRemoteId(curId); return p ? p.machine : ""; };
  const termOfCur = () => { const p = parseRemoteId(curId); return p ? p.term : ""; };
  // the page's state with this chat's own id on that Server as the route's (the view and the details panel know a chat by its terminal id)
  const routed = (/** @type {any} */ st) => ({ ...st, route: { ...st.route, id: termOfCur() } });
  // a chat the view moves to (Carry on in a new chat) is on the same Server
  const navR = (/** @type {string} */ hash) => { const m = /^#\/sessions\/(t\d{1,8})(\?agent=[\w%-]+)?$/.exec(String(hash || "")); nav(m && machineOfCur() ? "#/sessions/" + encodeURIComponent(remoteId(machineOfCur(), m[1])) + (m[2] || "") : hash); };
  const lead = h("div", { class: "rchat-lead", role: "status" });
  // made the first time a chat opens here (a window that only ever shows a not-connected card never builds one)
  /** @type {any} */ let view_ = null;
  const mkView = () => createTermView({ setLearning, session: via.session, net, getState: () => routed(getState()), nav: navR, compact, onTogglePanel, panelOpen, attachSheet: false, lead, modelLink: () => linkOf(sess),
    setStats: (id, s) => { stats = { id, stats: s }; setStats(id, s); },
    onSplit: onSplit ? (a) => onSplit(a, curId) : null,
    outbox: outboxFor ? () => outboxFor(machineOfCur()) : null,
    readOnly: () => readOnlyText(sess),
    chatKey: (id) => remoteId(machineOfCur(), id),      // that Server's "t1" is not this computer's
    accounts: () => (sess ? sess.accounts() : []).filter((a) => a && typeof a.name === "string").map((a) => ({ id: a.name, label: a.name, color: accountColor(a.name), kind: "" })) });
  const viewOf = () => view_ || (view_ = mkView());

  function drawLead(m) {
    const ro = readOnlyText(sess), notes = remoteBanners(m).filter((b) => !b.action), acts = chatActions(m.id) || [];
    const k = [m.name, ro, notes.map((b) => b.text).join("|"), acts.map((a) => a.id + ":" + a.label).join("|"), termOfCur()].join("#");
    if (k === leadSig) return; leadSig = k; clear(lead);
    lead.append(locTag({ name: m.name, status: m.status, reach: true }, true), h("span", { class: "rchat-lead-t" }, ro ? "Read only on " + m.name : "Runs on " + m.name + ": its terminal, files and CLI login are there"));
    if (ro) lead.append(h("span", { class: "rchat-ro", title: ro }, "Read only"));
    for (const b of notes) lead.append(h("span", { class: "rchat-lead-n" }, b.text));
    const term = termOfCur();
    for (const a of acts) lead.append(h("button", { class: "btn btn--sm rchat-act", type: "button", title: a.label + " (on " + m.name + ")", onClick: () => a.run(term) }, a.label));      // the Server's own words
  }

  function drawPlaceholder(id) {
    const st = getState(), r = findRemote(st.machines || [], id);
    const k = r ? [id, r.machine.status, r.machine.name, r.machine.lastSeen, r.machine.problem, r.machine.note, r.chat.name, chatName(id), r.chat.status, r.chat.cwd, r.chat.project, projectColorOn(r.machine, r.chat.project)].join("|") : id + "|gone";
    if (k === sig && forId === id) return;
    sig = k; forId = id; clear(head); clear(banner_); clear(body); clear(dock); placeholder.classList.remove("rchat--off");
    if (!r) { put(head, compact ? null : sidebarToggle(), h("div", { class: "chat-title" }, h("b", null, "Chat on a Linked Server"))); body.append(h("div", { class: "empty-note rchat-note" }, "This chat is no longer listed by its Server.")); return; }
    const { machine: m, chat: c } = r, ok = reachable(m), loc = { name: m.name, status: m.status, reach: ok };
    placeholder.classList.toggle("rchat--off", !ok);
    const [pc, label] = ok ? PILL[c.status] || PILL.idle : ["idle", m.status === "reconnecting" ? "Reconnecting" : "Last copy"];
    const pill = h("span", { class: "pill pill--" + pc }, h("span", { class: "dot " + (ok ? "dot--" + (pc === "needs" ? "needs" : pc) : "dot--stopped") }), label);
    const proj = c.project || baseName(c.cwd) || "Home";
    if (compact) put(head, pill, locTag(loc, true), h("span", { class: "grow" }));
    else put(head, sidebarToggle(), h("div", { class: "chat-title" }, h("b", null, chatName(id) || c.name), h("div", { class: "chat-sub" }, chip({ label: proj, dot: projectColorOn(m, c.project) || projColor(c.cwd), title: c.cwd }), locTag(loc, true))),
      h("span", { class: "grow" }), pill,
      onSplit ? h("button", { class: "iconbtn hd-add-wide", type: "button", "aria-label": "Open another chat beside this one", title: "Open another chat beside this one", onClick: (e) => onSplit(e.currentTarget, id) }, icon("layout", 18)) : null,
      onSplit ? h("button", { class: "iconbtn hd-add", type: "button", "aria-label": "Open another chat", title: "Open another chat", onClick: (e) => onSplit(e.currentTarget, id) }, icon("plus", 18)) : null);      // phone, one chat open (chat.css): the desktop button above is hidden under 600 px
    // the connection banner (spec 5.6 item 11, lib/machines.js remoteBanner has the kinds): what is wrong and the one thing to do about it, with the server icon
    const btn = (label, onClick, title) => h("button", { class: "btn btn--sm", type: "button", title, onClick }, label);
    const acts = { retry: () => btn("Retry now", () => retry(m.id)), check: () => btn("Check again", () => retry(m.id)), again: () => btn("Try again", () => retry(m.id)), link: () => (pairAgain ? btn("Link again", () => pairAgain(), "Link a Server, in Settings") : null) };
    for (const b of remoteBanners(m)) {
      const el2 = banner(b.kind, "", b.text, b.action ? acts[b.action]() : null), ic = el2.querySelector(".banner-ic");
      if (ic) { clear(ic); ic.append(icon("server", 15)); }
      el2.classList.add("rchat-banner", "rchat-banner--" + b.key);
      banner_.append(el2);
    }
    body.append(h("div", { class: "rchat-note" },
      h("p", null, "This chat runs on " + m.name + ": its terminal, files and CLI login are all there."),
      h("p", { class: "empty-note" }, !ok ? "This is the last copy this app saw. It opens here again once " + m.name + " is connected." : !sessionOf ? "This Server is a preview: its chats open in its own Web console." : m.status === "connected" ? "Opening it…" : "Connecting to " + m.name + "…")));
    dock.append(h("div", { class: "dock-in" }, h("div", { class: "composer rchat-composer off", "aria-disabled": "true" },
      h("span", { class: "rchat-ph" }, !ok ? "Can't send: " + m.name + " is not connected" : !sessionOf ? "Can't answer a preview Server from here" : "Connecting to " + m.name + "…"))));
  }

  const showEl = (/** @type {HTMLElement} */ x) => { if (el.firstChild !== x || el.childNodes.length !== 1) { clear(el); el.append(x); } };
  function drop() { if (live && view_) view_.hide(); live = false; sess = null; via.follow(); sessFor = ""; leadSig = ""; stats = null; }
  function update(st) {
    const id = String(st.route.id || "");
    if (id !== curId) { if (live && view_) view_.hide(); live = false; curId = id; stats = null; }
    const mId = machineOfCur();
    if (mId !== sessFor) { drop(); sessFor = mId; }
    if (!sess && sessionOf && mId) { sess = sessionOf(mId); via.follow(); }
    const r = findRemote(st.machines || [], id);
    const usable = !!(r && sess && r.machine.status === "connected" && reachable(r.machine) && sess.open());
    if (usable) { const v = viewOf(); showEl(v.el); drawLead(r.machine); live = true; v.update(routed(st)); return; }
    if (live && view_) { view_.hide(); live = false; }
    showEl(placeholder); drawPlaceholder(id);
  }
  return {
    el,
    net,
    get composer() { return viewOf().composer; },
    toChat: () => { if (live && view_) view_.toChat(); },
    insert: (/** @type {string} */ text) => viewOf().insert(text),
    update,
    show(id) { const st = getState(); update({ ...st, route: { ...st.route, id } }); },
    hide() { drop(); curId = ""; sig = ""; forId = ""; },
    focus: () => { if (live && view_) view_.focus(); },
    /** The details panel's data for the chat on screen (app.js draws a panel pointed at this Server): null when it is not open here. The panel is drawn from a state
     *  shaped like the page's (lib/termPanel.js, ui/panel.js), so st is the page's with that Server's terminals, connection and this chat's numbers in it. */
    panel() {
      if (!live || !sess) return null;
      const st = { ...routed(getState()), v2terms: sess.terms(), conn: sess.open() ? "open" : "closed", termStats: stats }, td = terminalPanelData(st, termOfCur());
      return td ? { st, session: td.session, td, net } : null;
    },
    flashFor: (/** @type {string} */ id, /** @type {string} */ kind, /** @type {string} */ text) => { const p = parseRemoteId(id); if (p && p.machine === machineOfCur() && view_) view_.flashFor(p.term, kind, text); },
  };
}
