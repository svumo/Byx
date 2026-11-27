// A chat on a Linked Server (Server switching, lib/machines.js), as one chat on the page or inside a split window (ui/mux.js): where the chat runs, its
// state and the connection banners. Reading and answering its conversation from here is not built yet, so the composer is switched off: nothing here sends anything.
// Connected: "this chat runs there". Reconnecting: a banner with Retry now. Offline: the last copy, dimmed and read only, with Try again. Revoked: Link again
// (Settings). A protocol level this app can't use: what to update. A level that differs but works: a quiet note.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, sidebarToggle } from "../components.js";
import { projColor } from "../lib/projColor.js";
import { baseName } from "../lib/group.js";
import { findRemote, reachable, statusText } from "../lib/machines.js";

/** The neutral location tag (a server icon and the machine's name) on rows, tabs and chat headers. loc: { name, status, reach }. lg: the chat header's larger one. */
export function locTag(loc, lg) {
  const off = !loc.reach;
  return h("span", { class: "loc" + (lg ? " loc--lg" : "") + (off ? " loc--off" : ""), title: "Runs on " + loc.name + (off ? " · " + (loc.status === "revoked" ? "no longer paired" : loc.status === "reconnecting" ? "reconnecting" : "offline") : "") },
    icon("server", lg ? 13 : 11), h("span", { class: "loc-t" }, loc.name));
}

const PILL = { running: ["running", "Running"], needs_you: ["needs", "Needs you"], failed: ["failed", "Failed"], stopped: ["idle", "Stopped"], idle: ["idle", "Idle"] };

/**
 * getState: the app's state (st.machines, st.route). compact: inside a split window (the window's bar has the title). onSplit(anchor, id): "Open beside".
 * retry(id): ask the machine's provider to reconnect now. pairAgain(): open Link a Server (Settings); null leaves the button out.
 */
export function createRemoteChat({ getState, compact = false, onSplit = null, retry = () => {}, pairAgain = null }) {
  const head = h("header", { class: "chat-head" }), banner = h("div", { class: "rchat-banners" }), body = h("div", { class: "chat-body rchat-body" }), dock = h("div", { class: "dock" });
  const el = h("section", { class: "chat rchat", "aria-label": "Chat on a Linked Server" }, head, banner, body, dock);
  let sig = "", forId = "";

  function draw(id) {
    const st = getState(), r = findRemote(st.machines || [], id);
    const k = r ? [id, r.machine.status, r.machine.name, r.machine.lastSeen, r.machine.problem, r.machine.note, r.chat.name, r.chat.status, r.chat.cwd, r.chat.project].join("|") : id + "|gone";
    if (k === sig && forId === id) return;
    sig = k; forId = id; clear(head); clear(banner); clear(body); clear(dock); el.classList.remove("rchat--off");
    if (!r) { put(head, compact ? null : sidebarToggle(), h("div", { class: "chat-title" }, h("b", null, "Chat on a Linked Server"))); body.append(h("div", { class: "empty-note rchat-note" }, "This chat is no longer listed by its Server.")); return; }
    const { machine: m, chat: c } = r, ok = reachable(m), loc = { name: m.name, status: m.status, reach: ok };
    el.classList.toggle("rchat--off", !ok);
    const [pc, label] = ok ? PILL[c.status] || PILL.idle : ["idle", m.status === "reconnecting" ? "Reconnecting" : "Last copy"];
    const pill = h("span", { class: "pill pill--" + pc }, h("span", { class: "dot " + (ok ? "dot--" + (pc === "needs" ? "needs" : pc) : "dot--stopped") }), label);
    const proj = c.project || baseName(c.cwd) || "Home";
    if (compact) put(head, pill, locTag(loc, true), h("span", { class: "grow" }));
    else put(head, sidebarToggle(), h("div", { class: "chat-title" }, h("b", null, c.name), h("div", { class: "chat-sub" }, chip({ label: proj, dot: projColor(c.cwd), title: c.cwd }), locTag(loc, true))),
      h("span", { class: "grow" }), pill,
      onSplit ? h("button", { class: "iconbtn", type: "button", "aria-label": "Open another chat beside this one", title: "Open another chat beside this one", onClick: (e) => onSplit(e.currentTarget, id) }, icon("layout", 18)) : null);
    // the connection banner: what is wrong and the one thing to do about it
    const bar = (cls, text, btn) => h("div", { class: "rchat-banner rchat-banner--" + cls, role: "status" }, icon("server", 15), h("span", { class: "grow" }, text), btn);
    const btn = (label, onClick, title) => h("button", { class: "btn btn--sm", type: "button", title, onClick }, label);
    if (m.status === "reconnecting") banner.append(bar("wait", "Lost " + m.name + ". Reconnecting… The chat keeps running there; nothing is lost.", btn("Retry now", () => retry(m.id))));
    else if (m.status === "offline" && m.problem) banner.append(bar("bad", m.problem + " Showing the last copy, read only.", btn("Check again", () => retry(m.id))));
    else if (m.status === "offline") banner.append(bar("off", m.name + " is " + statusText(m).toLowerCase() + ". Showing the last copy, read only. It may still be running there.", btn("Try again", () => retry(m.id))));
    else if (m.status === "revoked") banner.append(bar("bad", "This Server removed this device. Link it again to see its chats here.", pairAgain ? btn("Link again", () => pairAgain(), "Link a Server, in Settings") : null));
    if (ok && m.note) banner.append(bar("off", m.note, null));
    body.append(h("div", { class: "rchat-note" },
      h("p", null, "This chat runs on " + m.name + ": its terminal, files and CLI login are all there. This window only shows it."),
      h("p", { class: "empty-note" }, ok ? "Reading and answering it from here comes in a later update. Until then, open it in " + m.name + "'s own Web console." : "This is the last copy this app saw.")));
    dock.append(h("div", { class: "dock-in" }, h("div", { class: "composer rchat-composer", "aria-disabled": "true" },
      h("span", { class: "rchat-ph" }, ok ? "Answering from here is not available yet" : "Can't send: " + m.name + " is not connected"))));
  }
  return {
    el,
    update(st) { draw(st.route.id); },
    show(id) { draw(id); },
    hide() { sig = ""; forId = ""; },
  };
}
