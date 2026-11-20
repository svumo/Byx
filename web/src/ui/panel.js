// Right-hand panel of a terminal chat (340px, collapsible): real facts about the terminal and what is attached to the chat.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { baseName, duration, sessionProject, accountColor } from "../lib/group.js";
import { resolveView, chatAliases } from "../lib/ticks.js";
import { modeLabel } from "../lib/termControls.js";
import { statusInfo } from "../lib/termData.js";
import { attachOffered } from "../lib/termPanel.js";
import { usageView } from "../lib/termSpend.js";
import { usageMap } from "../lib/group.js";
import { meter } from "../components.js";
import { createFiles } from "./files.js";
import { createWebView } from "./webview.js";
import { readSplit, panesOf, moveTab, layoutOf, zonesOf, slotOf, dragRatio, keyRatio, clampPx, MIN_PANE, RATIO, SLOTS, SLOT_LABEL, SIDE_BY_SIDE_MIN } from "../lib/panelSplit.js";
import { menu } from "../components.js";

const TABS = [["context", "Context"], ["files", "Files"], ["web", "Browser"], ["process", "Process"], ["terminals", "Terminals"]];      // "Browser" is the live in-app browser; the status of the account's own Chrome is a section of Context

const ids = TABS.map((t) => t[0]), KEY = "pi.v2.panelSplit";          // saved per browser: which pane each tab sits in and where the dividers are
const stored = () => { try { return localStorage.getItem(KEY) || ""; } catch { return ""; } };

/** opts.web: { send, on }: the socket and message bus the Web tab talks to the live browser through. */
export function createPanel({ openAttach, useFile, web: webIO } = {}) {
  let last = null, split = readSplit(stored(), ids);
  const web = webIO ? createWebView({ ...webIO, onChange: () => redraw() }) : null;          // the live browser's tab: one persistent element, like the Files tab
  const files = createFiles({ useFile });          // one persistent element: it keeps its folder and preview while this panel redraws
  const el = h("aside", { class: "panel", "aria-label": "Session details" });

  const section = (title, icn, color, empty) => h("section", { class: "psec" },
    h("div", { class: "psec-h" }, h("span", { class: "psec-i", style: { color } }, icon(icn, 15)), h("span", { class: "sec-title" }, title)),
    h("div", { class: "empty-note" }, empty));
  const kv = (k, v, mono) => h("div", { class: "kv" }, h("span", null, k), h("b", { class: mono ? "mono" : null }, v || "none"));

  // Usage and cost of this chat: the context window, the tokens the whole session used, and what they would cost at API list prices (the numbers come with the chat: v2/term-spend.js).
  function usageSection(st, session, acc) {
    const ts = st.termStats, v = usageView(ts ? ts.stats : null, (usageMap(st) || {})[acc] || null, { id: session.id, statsFor: ts ? ts.id : "" });
    const sec = h("section", { class: "psec psec-use" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Usage and cost")));
    if (v.state === "loading") { sec.append(h("div", { class: "empty-note" }, "Loading this chat's usage…")); return sec; }
    if (v.context) sec.append(h("div", { class: "kv" }, h("span", null, "Context"), h("b", { class: "use-ctx" }, meter(v.context.pct, { small: true }), h("span", null, v.context.text))));
    if (v.cost) sec.append(h("div", { class: "kv" }, h("span", null, "Cost"), h("b", { title: v.cost.title, class: "use-cost" }, v.cost.text)));
    if (v.tokens != null) sec.append(h("div", { class: "kv" }, h("span", null, "Tokens used"), h("b", null, v.tokens)));
    for (const r of v.rows) sec.append(h("div", { class: "kv kv--sub" }, h("span", null, r.label), h("b", null, r.value)));
    if (v.models.length) { sec.append(h("div", { class: "use-sub" }, "By model")); for (const m of v.models) sec.append(h("div", { class: "kv kv--sub" }, h("span", null, m.label), h("b", null, m.value))); }
    for (const t of v.notes) sec.append(h("div", { class: "empty-note use-note" }, t));
    return sec;
  }

  // What one tab shows, drawn into `body`. session: a terminal chat as termAsSession() makes it. td: { siblings, browser } from termPanel.js terminalPanelData().
  function renderTab(tab, body, st, session, td) {
    if (!session) { body.append(h("div", { class: "empty-note" }, "Open a chat to see what it can use and what it is running.")); return; }
    const proj = sessionProject(session, st.projects), acct = { acc: session.acc || "" };           // the terminal's own account (termAsSession)
    if (tab === "context") {
      // A terminal a workflow step is running in: say so first, with a way to the run (what the step is, which run, how to see it).
      const wf = session.workflow;
      if (wf && wf.runId) body.append(h("section", { class: "psec psec-wf" }, h("div", { class: "psec-h" }, h("span", { class: "psec-i", style: { color: "var(--accl)" } }, icon("flow", 15)), h("span", { class: "sec-title" }, "Part of a workflow run")),
        kv("Workflow", wf.workflowName || wf.workflowId), kv("Step", wf.step || wf.nodeId), kv("Run", String(wf.runId).replace(/^r_/, "").slice(-8), true),
        h("a", { class: "btn", style: { marginTop: "8px", display: "inline-flex" }, href: "#/workflows/run/" + encodeURIComponent(wf.runId) }, "Open the run")));
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "This chat")),
        kv("Folder", baseName(session.cwd) || "Home"), kv("Path", session.cwd, true), proj ? kv("Project", proj.name + (proj.branch ? " · " + proj.branch : "")) : null,
        kv("Model", session.model), kv("Mode", modeLabel(session.mode)),
        h("div", { class: "kv" }, h("span", null, "Account"), h("b", null, h("span", { class: "dot", style: { background: accountColor(acct.acc), marginRight: "6px" } }), acct.acc || "unknown")),
        kv("PID", session.pid && session.alive !== false ? String(session.pid) : "not running", true)));      // the terminal's process id (also on the Process tab)
      body.append(usageSection(st, session, acct.acc));
      // What this chat has, from the attach model (closest level wins), with the picker one click away. A terminal chat can tick things too (saved under chat:<id>).
      const rows = resolveView(st.attach, { project: proj ? proj.name : null, chats: chatAliases(session) }).filter((r) => r.state !== "excluded");
      const canAttach = attachOffered(session) && openAttach;
      const attached = (type, title, icn, color, empty) => {
        const mine = rows.filter((r) => r.type === type);
        const sec = h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "psec-i", style: { color } }, icon(icn, 15)), h("span", { class: "sec-title" }, title), h("span", { class: "grow" }),
          canAttach ? h("button", { class: "linkbtn", type: "button", onClick: () => openAttach(session, type) }, "+ Attach") : null));
        if (!mine.length) sec.append(h("div", { class: "empty-note" }, empty));
        for (const r of mine) sec.append(h("div", { class: "pk-line" }, h("span", { class: "dot", style: { background: color } }), h("span", { class: "pk-line-t" }, r.id), h("small", null, r.state === "inherited" ? (r.source === "everywhere" ? "everywhere" : r.source.replace(/^project:/, "")) : "this chat")));
        return sec;
      };
      body.append(attached("workflow", "Workflows", "flow", "var(--accl)", "None attached."));
      body.append(attached("skill", "Skills", "bolt", "var(--skill)", "None attached."));
      body.append(attached("memory", "Memory", "book", "var(--tx2)", "Nothing attached."));
      body.append(section("Projects", "folder", "var(--proj)", proj ? proj.name + " is the project of this chat." : "This folder is not a saved project."));
      body.append(chromeSection(session, td));
    } else if (tab === "files") {
      files.show(session.id); body.append(files.el);
    } else if (tab === "web") {
      if (web) { web.show(session.id, st.conn); body.append(web.el); } else body.append(h("div", { class: "empty-note" }, "The live browser is not available here."));
    } else if (tab === "process") {
      const status = session.alive === false ? "Stopped" : statusInfo(session.status).label;
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Process")),
        kv("PID", session.pid ? String(session.pid) : "", true), kv("Status", status),
        kv("Started", session.started ? new Date(session.started).toLocaleTimeString() : ""), kv("Up for", session.started ? duration(Date.now() - session.started) : ""),
        kv("Kind", "Claude Code terminal")));
    } else if (tab === "terminals") {
      // This chat's own process first, then the other live terminals in the same folder (what else is running there).
      const line = (t, me) => h("div", { class: "pk-line" }, h("span", { class: "dot dot--" + statusInfo(t.status).dot }), h("span", { class: "pk-line-t" }, (me ? "This chat" : t.name) + (t.account ? " · " + t.account : "")), h("small", { class: "mono" }, t.pid ? "pid " + t.pid : "no process"));
      body.append(h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "In this folder")),
        line({ name: session.name, status: session.status, account: session.account, pid: session.pid }, true),
        ...((td && td.siblings) || []).map((t) => h("a", { class: "pk-line pk-link", href: "#/sessions/" + encodeURIComponent(t.id) }, h("span", { class: "dot dot--" + statusInfo(t.status).dot }), h("span", { class: "pk-line-t" }, t.name + (t.account ? " · " + t.account : "")), h("small", { class: "mono" }, t.pid ? "pid " + t.pid : "no process"))),
        td && td.siblings && td.siblings.length ? null : h("div", { class: "empty-note" }, "No other terminal is running in " + (baseName(session.cwd) || "this folder") + ".")));
    }
  }
  // The account's own Chrome (not the live in-app browser): open or closed, the Claude extension, the Claude login. Part of the Context tab.
  function chromeSection(session, td) {
    const b = td && td.browser;
    return h("section", { class: "psec" }, h("div", { class: "psec-h" }, h("span", { class: "sec-title" }, "Chrome for " + (session.account || "this account"))),
      b && b.row ? [kv("Chrome", b.row.chromeOpen ? "Open" : "Closed"), kv("Claude extension", b.row.extension ? "Installed" : "Not installed"), kv("Claude login", b.row.claudeLoggedIn === true ? "Signed in" : b.row.claudeLoggedIn === false ? "Signed out" : "Unknown")] : null,
      h("div", { class: "empty-note", role: "status" }, b ? b.text : "The browser status has not loaded yet."),
      b && b.row && b.row.next ? h("div", { class: "empty-note" }, "Next: " + b.row.next) : null);
  }

  // ---- the grid: four panes (top left, top right, bottom left, bottom right), each with its own tabs. A tab is dragged between them, or moved from the button's menu (touch and keyboard).
  const pane = (slot) => {
    const tabs = h("div", { class: "panel-tabs", role: "tablist" }), body = h("div", { class: "panel-body" });
    const mv = h("button", { type: "button", class: "iconbtn pane-mv", "aria-haspopup": "menu", onClick: () => moveMenu(slot, mv) }, icon("layout", 14));
    const el = h("section", { class: "pane pane--" + slot, "aria-label": "Details, " + SLOT_LABEL[slot] }, h("div", { class: "pane-h" }, tabs, mv), body);
    return { slot, tabs, body, mv, el, active: "" };
  };
  const P = { tl: pane("tl"), tr: pane("tr"), bl: pane("bl"), br: pane("br") };
  const sep = (cls, orient, label) => h("div", { class: cls, role: "separator", "aria-orientation": orient, tabindex: "0", "aria-label": label, title: "Drag to resize, double click to reset", "aria-valuemin": "20", "aria-valuemax": "80" });
  const hdiv = sep("pane-div", "horizontal", "Resize the top and bottom rows"), vdT = sep("pane-vdiv", "vertical", "Resize the two panes in the top row"), vdB = sep("pane-vdiv", "vertical", "Resize the two panes in the bottom row");
  const rowT = h("div", { class: "prow prow--top" }, P.tl.el, vdT, P.tr.el), rowB = h("div", { class: "prow prow--bottom" }, P.bl.el, vdB, P.br.el);
  let dragging = false, pending = false, dragId = "";
  const zones = {};
  for (const s of SLOTS) {
    const z = zones[s] = h("div", { class: "pane-drop", hidden: true }, h("span", null));
    z.addEventListener("dragover", (e) => { if (!dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; z.classList.add("on"); });
    z.addEventListener("dragleave", () => z.classList.remove("on"));
    z.addEventListener("drop", (e) => { e.preventDefault(); const id = dragId; endDrag(); if (id) place(id, s); });
  }
  el.append(rowT, hdiv, rowB, ...SLOTS.map((s) => zones[s]));

  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(split)); } catch { /* the split is only a convenience */ } };
  const place = (id, to) => {
    const next = moveTab(split, id, to, ids); if (next === split) return;
    split = next; P[to].active = id; save(); redraw();
    // two panes side by side need room: a narrow panel is widened (app.js listens)
    const row = layoutOf(split, ids).rows.find((r) => r.cells.includes(to)), w = el.getBoundingClientRect().width;
    if (row && row.cells.length === 2 && w && w < SIDE_BY_SIDE_MIN) document.dispatchEvent(new CustomEvent("pi:panel-min", { detail: { width: SIDE_BY_SIDE_MIN } }));
  };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function moveMenu(slot, anchor) {
    const id = P[slot].active; if (!id) return;
    const now = panesOf(split, ids);
    menu(anchor, [{ title: "Move this tab to" }, ...SLOTS.filter((s) => s !== slot).map((s) => ({ label: cap(SLOT_LABEL[s]), value: s, hint: now[s].length ? "joins its tabs" : "new pane" }))], (it) => place(id, it.value));
  }
  function endDrag() {
    dragging = false; dragId = ""; el.classList.remove("panel--dragging"); for (const s of SLOTS) { zones[s].classList.remove("on"); zones[s].hidden = true; }
    if (pending) { pending = false; redraw(); }
  }
  addEventListener("dragend", () => { if (dragging) endDrag(); }, true); addEventListener("drop", () => { if (dragging) setTimeout(() => dragging && endDrag(), 0); }, true);
  function startDrag(id, e) {
    dragId = id; try { e.dataTransfer.setData("application/x-pi-tab", id); e.dataTransfer.effectAllowed = "move"; } catch { /* ignore */ }
    setTimeout(() => {                                // after the browser has taken its drag image, so the overlay cannot cancel the drag
      if (!dragId) return;
      dragging = true; el.classList.add("panel--dragging");
      const zs = zonesOf(split, ids), now = panesOf(split, ids), cur = slotOf(split, dragId);
      for (const s of SLOTS) {
        const z = zones[s], r = zs[s];
        z.style.cssText = "left:calc(" + r.left + "% + 4px);top:calc(" + r.top + "% + 4px);width:calc(" + r.width + "% - 8px);height:calc(" + r.height + "% - 8px)";      // inset 4px so neighbouring zones do not touch
        z.firstChild.textContent = s === cur ? "Keep it here" : now[s].length ? "Add it to the " + SLOT_LABEL[s] + " tabs" : "Split: show it in the " + SLOT_LABEL[s];
        z.hidden = false;
      }
    }, 0);
  }
  // Each divider: a drag on the window while it lasts (not only through pointer capture), so it follows the pointer over the chat, an iframe or anything else.
  function wireDivider(div, vertical, rectOf, get, set) {
    const put = (r) => { const b = rectOf(); set(vertical ? clampPx(r, b.width, MIN_PANE.w) : clampPx(r, b.height, MIN_PANE.h)); };      // never a sliver
    const onMove = (e) => { const b = rectOf(); put(vertical ? dragRatio(e.clientX, b.left, b.width) : dragRatio(e.clientY, b.top, b.height)); };
    const end = (e) => {
      if (!div.classList.contains("rz--drag")) return;
      div.classList.remove("rz--drag"); el.classList.remove("panel--sizing", "panel--sizing-x"); removeEventListener("pointermove", onMove); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      try { div.releasePointerCapture(e.pointerId); } catch { /* ignore */ } save();
    };
    div.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault(); try { div.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      div.classList.add("rz--drag"); el.classList.add("panel--sizing"); if (vertical) el.classList.add("panel--sizing-x");
      addEventListener("pointermove", onMove); addEventListener("pointerup", end); addEventListener("pointercancel", end);
    });
    div.addEventListener("dblclick", () => { set(RATIO.def); save(); });
    div.addEventListener("keydown", (e) => { const r = keyRatio(get(), e.key, e.shiftKey, vertical); if (r == null) return; e.preventDefault(); put(r); save(); });
  }
  wireDivider(hdiv, false, () => el.getBoundingClientRect(), () => split.ratio, (r) => { split = { ...split, ratio: r }; applyRatios(); });
  wireDivider(vdT, true, () => rowT.getBoundingClientRect(), () => split.cols.top, (r) => { split = { ...split, cols: { ...split.cols, top: r } }; applyRatios(); });
  wireDivider(vdB, true, () => rowB.getBoundingClientRect(), () => split.cols.bottom, (r) => { split = { ...split, cols: { ...split.cols, bottom: r } }; applyRatios(); });

  // Sizes: the rows share the height, the two panes of a row share its width; anything not split fills its space.
  function applyRatios() {
    const { rows, p } = layoutOf(split, ids), two = rows.length === 2, colT = p.tl.length && p.tr.length, colB = p.bl.length && p.br.length;
    rowT.style.flex = two ? split.ratio + " 1 0" : "1 1 0"; rowB.style.flex = two ? 1 - split.ratio + " 1 0" : "1 1 0";
    P.tl.el.style.flex = colT ? split.cols.top + " 1 0" : "1 1 0"; P.tr.el.style.flex = colT ? 1 - split.cols.top + " 1 0" : "1 1 0";
    P.bl.el.style.flex = colB ? split.cols.bottom + " 1 0" : "1 1 0"; P.br.el.style.flex = colB ? 1 - split.cols.bottom + " 1 0" : "1 1 0";
    hdiv.setAttribute("aria-valuenow", String(Math.round(split.ratio * 100))); vdT.setAttribute("aria-valuenow", String(Math.round(split.cols.top * 100))); vdB.setAttribute("aria-valuenow", String(Math.round(split.cols.bottom * 100)));
  }

  function drawPane(p, st, session, td) {
    const list = panesOf(split, ids)[p.slot], tabsOf = TABS.filter(([id]) => list.includes(id));
    if (!list.includes(p.active)) p.active = list[0] || "";
    // The Web tab keeps its element, address field and focus across redraws (the store changes every second): only its state is refreshed.
    const keepWeb = !!web && !!session && p.active === "web" && p.body.firstChild === web.el && p.body.childNodes.length === 1;
    clear(p.tabs); if (!keepWeb) clear(p.body);
    const live = web && session ? web.liveFor(session.id) : { open: false };
    for (const [id, label] of tabsOf) {
      const b = h("button", { type: "button", role: "tab", draggable: "true", class: "ptab" + (p.active === id ? " on" : "") + (id === "web" && live.open ? " ptab--live" + (live.busy ? " ptab--busy" : "") : ""), "aria-selected": String(p.active === id), title: "Drag to another part of the panel to split it", onClick: () => { p.active = id; redraw(); } }, label);
      b.addEventListener("dragstart", (e) => startDrag(id, e)); p.tabs.append(b);
    }
    p.mv.hidden = !list.length; p.mv.title = "Move this tab to another part of the panel"; p.mv.setAttribute("aria-label", "Move this tab to another part of the panel");
    if (keepWeb) web.show(session.id, st.conn); else if (p.active) renderTab(p.active, p.body, st, session, td);
  }
  // session: a terminal chat as termAsSession() makes it. td: { siblings, browser } from termPanel.js terminalPanelData().
  function draw(st, session, td) {
    last = { st, session, td };
    if (dragging) { pending = true; return; }         // the tab being dragged must stay in the page until it is dropped
    const { rows, p } = layoutOf(split, ids), two = rows.length === 2;
    for (const s of SLOTS) P[s].el.hidden = !p[s].length;
    rowT.hidden = !p.tl.length && !p.tr.length; rowB.hidden = !p.bl.length && !p.br.length; hdiv.hidden = !two;
    vdT.hidden = !(p.tl.length && p.tr.length); vdB.hidden = !(p.bl.length && p.br.length);
    el.classList.toggle("panel--split", two || rows[0].cells.length > 1);
    const corner = rows[0].cells[rows[0].cells.length - 1];      // the top-right-most pane: on a phone the close button sits over its tab row
    for (const s of SLOTS) P[s].el.classList.toggle("pane--corner", s === corner);
    for (const s of SLOTS) { if (p[s].length) drawPane(P[s], st, session, td); else { clear(P[s].tabs); clear(P[s].body); } }
    applyRatios();
    if (web && !(session && SLOTS.some((s) => p[s].length && P[s].active === "web"))) web.hide();      // another tab is showing: stop the picture stream
  }
  function redraw() { if (last) draw(last.st, last.session, last.td); }
  return { el, draw, redraw };
}
