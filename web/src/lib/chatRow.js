// One open chat as a tab shows it (a split window's tab row, ui/mux.js drawStrip, and a phone's tab strip, ui/phoneTabs.js): the title, the status dot, the project and its colour,
// for a terminal chat and for a Linked Server chat alike. `cid` is a chat id or a panel ref (a window that shows only a chat's Files, Browser ...).
import { chatName } from "./group.js";
import { projColor, projName, chatProject } from "./projColor.js";
import { statusInfo } from "./termData.js";
import { shownActivity, liveStatus } from "./activity.js";
import { seen } from "./seen.js";
import { isRemoteId, findRemote, REMOTE_DIR, projectColorOn } from "./machines.js";
import { WIN_TABS, panelOf, chatOf } from "./mux.js";

const panelLabel = (tab) => (WIN_TABS.find((t) => t[0] === tab) || [tab, tab])[1];

/** st: the app state (v2terms, machines). -> { id, s, title, sub, dot, act, cwd, rproj, loc, proj, pc }; act: the background work (lib/activity.js) or null; s is the terminal summary (none for a Linked Server chat), loc the Server's name and state. */
export function chatRow(st, cid) {
  const rm = isRemoteId(cid) ? findRemote(st.machines || [], cid) : null;
  let r;
  if (rm) { const ok = rm.machine.status === "connected"; r = { id: cid, title: chatName(cid) || rm.chat.name, sub: rm.machine.name, dot: !ok ? "stopped" : liveStatus(rm.chat) === "idle" && seen.isReady(cid) ? "ready" : statusInfo(liveStatus(rm.chat)).dot, act: ok ? shownActivity(rm.chat) : null, cwd: REMOTE_DIR + rm.chat.cwd, rproj: rm.chat.project, loc: { name: rm.machine.name, status: rm.machine.status, reach: ok }, pcolor: projectColorOn(rm.machine, rm.chat.project) }; }
  else {
    const pr = panelOf(cid), s = (st.v2terms || []).find((t) => t.id === chatOf(cid)), name = chatName(chatOf(cid)) || (s && (s.title || s.name)) || "Claude terminal";
    r = { s, id: cid, title: pr ? panelLabel(pr.tab) + " \u00b7 " + name : name, sub: s ? (s.project || (s.cwd || "").split(/[\\/]/).filter(Boolean).pop() || "") : "", dot: s && liveStatus(s) === "idle" && seen.isReady(cid) ? "ready" : statusInfo(s && liveStatus(s)).dot, act: shownActivity(s), cwd: s ? s.cwd || "" : "" };
  }
  const cp = r.s ? chatProject(r.s) : null; r.proj = cp ? cp.name : projName(r.cwd); r.pc = projColor(cp ? cp.key : r.cwd);      // the chat's recorded project first (a chat moved to another project takes its colour), as the sidebar does
  if (r.loc) { r.proj = r.rproj ? projName(r.rproj) || r.rproj : ""; if (r.rproj) r.pc = r.pcolor || projColor(r.rproj); r.who = { loc: r.loc, project: r.rproj, pcolor: r.pcolor }; }      // a Linked Server chat goes by the project its Server recorded, as in the sidebar (lib/machines.js remoteRows)
  return r;
}
