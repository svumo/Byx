// The tab "+" popover of the split view (spec 6.4, concept #split): "Create new chat" on top, then Recent (the chats not open in a window, needs-you first)
// with Open (a tab of this window) and Beside (a window of its own). Create new chat turns the same box into the quick start form: Agent | Plan, then the
// Model, Permissions, Project and Account pickers, the first message (optional), and Start beside / Start. What can be picked, what is sent and how the wait
// for the answer ends live in lib/startChat.js, as for the New chat screen (here its QUICK_START rules); the form hands the new chat's id to onStarted(id, beside). It keeps today's behaviour (the + list and its quick window) in the new look.
// Keyboard: arrows, Home and End move between the rows, Enter (or Space) opens the row in this window, Tab stays inside the box, Escape closes it and
// gives focus back to the "+" that opened it (a picker list open on top closes first).
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { segmented, picker, ptag, placeBox, trapTab, focusables } from "../components.js";
import { baseName } from "../lib/group.js";
import { createStartChat, picksSig, startNotice, FOLDER_GONE, SPACE_GONE, QUICK_START } from "../lib/startChat.js";
import { openModelMenu } from "./modelMenu.js";
import { folderIssue, contextChips } from "../lib/newChatModels.js";
import { readSpaces } from "../lib/spaces.js";
import { projColor, chatDot } from "../lib/projColor.js";
import { LOCAL_ID, whereOptions, machineOf, startRefusal } from "../lib/machines.js";
import { winMeta } from "../lib/mux.js";
import { fieldMic } from "./voiceButton.js";

let open = null;
// Messages whose start failed after their form was closed, newest last, each with the picks it was sent with. The next form takes one back, and keeps it until it starts or is cleared
const drafts = [];
/** Close the popover if one is open (focus stays where it is). */
export function closeQuickNew() { if (open) open.close(false); }
/** The popover that is open, or null (tests, and the toggle on a second press of the same "+"). */
export const quickNewOpen = () => open;

/**
 * anchor: the "+" (or "+ Attach a chat") it opens under. rows: lib/mux.js popRecent(). project: the folder a new chat starts in (the window's, "" = home).
 * account: the window's account, the form's first choice (else the one new chats start on).
 * onOpen(id): open in this window. onBeside(id): open in a window of its own. onStarted(id, beside): the quick start form started a chat.
 * remoteStart(machine id, ask) (Server switching on): the form gets a Where picker, This computer or a connected Linked Server; a chat there starts there
 * (app.js, lib/machines.js startChat: its own project by name, Agent or Plan, the first message) and its id is "<machine>~<id>".
 * sessionOf(machine id) (lib/linkedServers.js session): that Server's own account, model and permission mode lists. With a Server picked the Model, Permissions and Account pickers
 * are that Server's (lib/startChat.js picks, the same as New chat's chips) and Start sends them; until its list has arrived they are off and say why.
 * setLayout(patch) (app.js): saves a sidebar setting. With at least one Space the form has a Space picker (lib/newChatModels.js contextChips, the same rule as New chat), and the chat that started is put in the chosen Space
 * through it (sidebar.spaces, lib/spaces.js moveChat), only after the start has worked: by its id here, by "<Server>/<id>" (chatKey) on a Linked Server.
 * onState(fn) (app.js: the store's subscribe) -> stop(): fn runs when the page's state changes, so the form sees a picked Server drop, come back or be unlinked.
 * notice(card) (app.js: the toast corner): says why a chat did not start when the form was closed by then.
 * A second press on the same anchor closes it. Returns { el, close } (null when it only closed).
 */
export function openAttachPopover(anchor, { ws, bus, getState, rows = [], project = "", account: winAccount = "", onOpen, onBeside, onStarted, remoteStart = null, sessionOf = () => null, setLayout = null, onState = () => () => {}, notice = () => {} }) {
  if (open && open.anchor === anchor) { open.close(true); return null; }
  closeQuickNew();
  const el = h("div", { class: "pop tpop", role: "dialog", "aria-label": "Attach a chat" });
  let view = "list", stop = () => {};

  // ---- the list
  function drawList() {
    view = "list"; stop(); stop = () => {}; api.refill = () => false; clear(el);
    const mk = h("button", { class: "tp-new", type: "button", "data-row": "new", onClick: () => drawForm() },
      h("span", { class: "tp-plus", "aria-hidden": "true" }, icon("plus", 15)), h("span", { class: "tp-nt" }, h("b", null, "Create new chat"), h("small", null, "Opens in this window")));
    el.append(mk, h("div", { class: "sec-title tp-sec" }, "Recent"));
    const list = h("div", { class: "tp-list", role: "list" });
    if (!rows.length) list.append(h("div", { class: "tp-none" }, "No other chats to open"));
    for (const r of rows) {
      const m = winMeta(r.s), sub = h("small", null, m.project ? ptag(m.project.name, m.project.color) : null, r.s && r.s.loc ? h("span", null, r.s.loc.name) : null, r.when ? h("span", null, (m.project || (r.s && r.s.loc) ? "· " : "") + r.when) : null);
      const row = h("div", { class: "tp-row", role: "listitem", tabindex: "-1", "data-row": r.id, "aria-label": r.title + (r.when ? ", " + r.when : "") },
        chatDot(r.status, r.s), h("span", { class: "tp-t" }, h("b", null, r.title), sub),
        h("span", { class: "tp-a" },
          h("button", { class: "btn btn--ghost sm", type: "button", title: "Open here, as a tab of this window", onClick: () => pick(onOpen, r.id) }, "Open"),
          h("button", { class: "btn btn--ghost sm", type: "button", title: "Open beside, in a window of its own", onClick: () => pick(onBeside, r.id) }, "Beside")));
      list.append(row);
    }
    el.append(list);
    place(); mk.focus({ preventScroll: true });
  }
  const pick = (fn, id) => { close(false); if (fn) fn(id); };
  const items = () => [...el.querySelectorAll(".tp-new, .tp-row")];

  // ---- the quick start form
  function drawForm() {
    view = "form"; clear(el);
    const st = getState(), projects = st.projects || [];
    let kept = drafts.pop() || null, closed = false;
    let mode = kept ? kept.mode : "agent";
    const chat = createStartChat({ ws, bus, getState, rules: QUICK_START, account: kept ? kept.account : winAccount, remoteStart, sessionOf, setLayout, changed: () => drawModel() });
    if (kept) { const p = chat.picks(LOCAL_ID); if (p.modes.some((m) => m.value === kept.permission)) p.pick({ permission: kept.permission }); }
    let folder = kept ? (kept.where === LOCAL_ID ? kept.folder : "") : projects.length && folderIssue(project, projects) ? "" : project;      // a window outside every project starts at home; a kept folder is never swapped for it (goneNow)
    // The Space the chat goes into once it has started (none by default). Shown only when a Space exists; one deleted meanwhile is said and Start is refused (goneNow)
    const spacesOf = () => readSpaces((getState().sidebar || {}).spaces).spaces;
    const spaces = spacesOf();
    let space = kept ? kept.space : "";
    const spaceRows = [...spaces.map((x) => ({ value: x.id, label: x.name })), ...(space && !spaces.some((x) => x.id === space) ? [{ value: space, label: kept.spaceName, hint: "Gone", disabled: true }] : [])];
    const sPick = contextChips({ spaces, space }).some((c) => c.key === "space") || space
      ? picker({ label: "Space", value: space, options: [{ value: "", label: "No space" }, ...spaceRows], onChange: (v) => { space = v; repicked(); } }) : null;
    // With a Linked Server picked the three pickers are that Server's: a pick is remembered for that Server and is what Start sends. Where stays on it when it drops or is
    // unlinked (picksNow() is null then): the pickers go off and Start is refused, never moved to this computer
    let where = LOCAL_ID;
    const remoteM = () => (where === LOCAL_ID ? null : machineOf(getState().machines, where));
    const picksNow = () => chat.picks(where), take = (x) => { const p = picksNow(); if (p) p.pick(x); applyWhere(); };
    // the model field: a button that opens the one model picker (ui/modelMenu.js)
    const mText = h("span", { class: "pkb-l" });
    function drawModel() {
      const p = picksNow(); if (!p || p.state !== "ready") return;      // off: applyWhere says why
      mText.textContent = p.label; mPick.value = p.model; mPick.setAttribute("aria-label", "Model: " + p.label); p.ask();
    }
    const mPick = h("button", { type: "button", class: "pkb", "aria-haspopup": "dialog", onClick: () => {
      const p = picksNow(); if (!p || p.state !== "ready") return;
      openModelMenu(mPick, { ...p.modelMenu(), onPick: (v) => { p.pick({ model: v }); drawModel(); } });
    } }, mText, h("i", { class: "pkb-c", "aria-hidden": "true" }, "▾"));
    const pPick = picker({ label: "Permissions", options: picksNow().modes, value: picksNow().permission, onChange: (v) => take({ permission: v }) });
    const fPick = picker({ label: "Project", value: folder, onChange: (v) => { folder = v; repicked(); },
      options: [{ value: "", label: "Home", hint: "your home folder" }, ...projects.map((x) => ({ value: x.path, label: x.name || baseName(x.path), dot: projColor(x.path) }))] });
    const acctOpts = (p) => (p.accounts.length ? p.accounts : [{ value: p.account, label: p.account, dot: null }]);
    const aPick = picker({ label: "Account", value: picksNow().account, disabled: picksNow().accounts.length < 2, options: acctOpts(picksNow()), onChange: (v) => take({ account: v }) });      // another account has its own models and modes
    // Where it runs (Server switching): This computer, or a connected Linked Server. On a Server the folder is one of its projects (by name) and the Model, Permissions and Account
    // pickers are that Server's own (applyWhere), off until its list has arrived.
    let wopts = st.switching && remoteStart ? whereOptions(st.machines || []) : [];
    if (kept && kept.where !== LOCAL_ID && !wopts.some((o) => o.id === kept.where)) wopts = [...(wopts.length ? wopts : whereOptions([])), { id: kept.where, name: kept.whereName, ok: false, hint: "Not linked" }];      // unlinked meanwhile: Where stays on it and Start is refused
    const folderGone = () => { const m = remoteM(); return !!folder && (where === LOCAL_ID ? !!projects.length && !!folderIssue(folder, projects) : !m || !m.projects.includes(folder)); };
    // The picked folder or Space no longer exists: why Start is refused ("" when both do). An unlinked Server is said first (startRefusal)
    const goneNow = () => (where !== LOCAL_ID && !remoteM() ? "" : folderGone() ? FOLDER_GONE : space && !spacesOf().some((x) => x.id === space) ? SPACE_GONE : "");
    const folderOpts = () => [...folderRows(), ...(folderGone() ? [{ value: folder, label: baseName(folder), hint: "Gone", disabled: true }] : [])];
    const folderRows = () => { const m = remoteM(); return where !== LOCAL_ID ? [{ value: "", label: "Home", hint: "its home folder" }, ...((m && m.projects) || []).map((n) => ({ value: n, label: n }))] : [{ value: "", label: "Home", hint: "your home folder" }, ...projects.map((x) => ({ value: x.path, label: x.name || baseName(x.path), dot: projColor(x.path) }))]; };
    const wPick = wopts.length > 1 ? picker({ label: "Where", value: where, options: wopts.map((o) => ({ value: o.id, label: o.name, hint: o.hint, disabled: !o.ok })),
      onChange: (v) => { where = v; folder = ""; repicked(); watch(); } }) : null;
    const repicked = () => { if (!chat.busy()) say("", ""); applyWhere(); };      // what the line said was about the pick before
    const sigNow = () => picksSig(picksNow()) + "|" + goneNow();
    let noted = false /* the line says why the pickers are off, or what is gone */, lastSig = sigNow(), unwatch = () => {};
    // The Server's list arriving (or its accounts changing), or the Server dropping, coming back or being unlinked, updates the pickers while the form is open
    const refresh = () => { if (sigNow() !== lastSig) applyWhere(); };
    function watch() { unwatch(); unwatch = () => {}; const m = remoteM(), sess = m ? sessionOf(m.id) : null; if (sess && typeof sess.on === "function") unwatch = sess.on(refresh); }
    function applyWhere() {
      const c = picksNow(), gone = goneNow(), said = msg.textContent; lastSig = sigNow();
      fPick.setOptions(folderOpts()); fPick.setValue(folder);
      if (said !== gone && [FOLDER_GONE, SPACE_GONE].includes(said)) say("", "");      // it is back
      if (c && c.state === "ready") {
        drawModel();
        pPick.setOptions(c.modes); pPick.setValue(c.permission);
        aPick.setOptions(acctOpts(c)); aPick.setValue(c.account);
        mPick.disabled = pPick.disabled = false; aPick.disabled = c.accounts.length < 2;
        if (gone && !chat.busy() && !msg.classList.contains("err")) { say("", gone); noted = true; } else if (noted) say("", "");
        return;
      }
      const word = !c || c.state === "dropped" ? "Not connected" : c.state === "waiting" ? "Waiting…" : "Default";      // off, with the reason in the message line
      mText.textContent = word; mPick.value = ""; mPick.disabled = true;
      for (const p of [pPick, aPick]) { p.setOptions([{ value: "", label: word }]); p.setValue(""); p.disabled = true; }
      if (chat.busy() || msg.classList.contains("err")) return;      // how a start ends is said over why the pickers are off
      say("", c ? c.note.text : startRefusal(null)); noted = true;
    }
    const field = (label, p) => h("label", { class: "tp-pk" }, h("span", null, label), p);
    const ta = h("textarea", { class: "tp-ta", rows: 3, placeholder: "First message (optional)", "aria-label": "First message (optional)" });
    const msg = h("div", { class: "tp-msg", role: "status" });
    const mic = fieldMic(() => ta, (k, t) => say(k ? "err" : "", t));      // voice input into the first message
    const beside = h("button", { class: "btn", type: "button", onClick: () => start(true) }, "Start beside");
    const go = h("button", { class: "btn btn--primary", type: "button", onClick: () => start(false) }, "Start");
    el.append(
      h("div", { class: "tp-h" },
        h("button", { class: "iconbtn tp-back", type: "button", "aria-label": "Back to the list", title: "Back", onClick: () => { if (!chat.busy()) drawList(); } }, icon("chevron", 14)),
        h("b", null, "New chat"),
        h("button", { class: "iconbtn tp-x", type: "button", "aria-label": "Close", title: "Close", onClick: () => close(true) }, icon("x", 14))),
      h("div", { class: "tp-form" },
        segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, full: true, label: "Agent or Plan", onChange: (v) => { mode = v; } }),
        h("div", { class: "tp-pkg" }, wPick ? field("Where", wPick) : null, field("Model", mPick), field("Permissions", pPick), field("Project", fPick), sPick ? field("Space", sPick) : null, field("Account", aPick)),
        ta, msg, h("div", { class: "tp-acts" }, mic.el, beside, go)));
    const say = (k, t) => { noted = false; msg.className = "tp-msg" + (k ? " " + k : ""); msg.textContent = t; place(); };      // the box grows with its line, so Start stays in view
    const lock = (on) => { for (const b of [go, beside, ta]) b.disabled = on; };
    const fail = (t) => { lock(false); say("err", t); ta.focus(); };
    const draft = () => { const p = chat.picks(LOCAL_ID); return { text: ta.value.trim(), mode, where, whereName: (wopts.find((o) => o.id === where) || {}).name || "", folder, space, spaceName: (spaceRows.find((x) => x.value === space) || {}).label || "", account: p.account, permission: p.permission }; };
    function start(beside) {
      if (mic.active()) { mic.flush().then(() => start(beside)); return; }      // Start while recording: the final words first
      const to = remoteM(), sent = draft(), gone = goneNow();
      if (gone && !chat.busy()) { say("err", gone); return; }
      // A failure with the form closed: a notice, and the message goes back to the form that is open (when nothing is typed there) or to the next one
      const failed = (t) => {
        const why = t || "Could not start the chat on " + to.name + ".";
        if (!closed) { fail(why); return; }
        if (sent.text) drafts.push(sent);
        notice(startNotice(why, !sent.text ? "" : open && open.refill() ? "Your message is back in the form." : "Your message is kept: press + and Create new chat."));
      };
      chat.start(where, { text: ta.value.trim(), project: folder || "~", plan: mode === "plan", space }, {
        refused: (t) => say("err", t),
        waiting(t) { lock(true); say("", t); },
        failed, crashed: failed,
        started(id) { kept = null; close(false); onStarted(id, beside); },
      });
    }
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); start(false); } });
    if (kept) ta.value = kept.text;
    if (kept && kept.where !== LOCAL_ID) {
      where = kept.where; folder = kept.folder; wPick.setValue(where); watch();
    }
    if (kept) applyWhere(); else drawModel();
    const unstate = onState(refresh);
    stop = () => { closed = true; if (kept && !chat.busy() && ta.value.trim()) drafts.push(draft()); chat.stop(); unwatch(); unstate(); };
    api.busy = chat.busy;
    api.refill = () => { if (ta.value.trim() || chat.busy() || document.body.querySelector(".menu, .mm-pop")) return false; stop(); drawForm(); return true; };
    place(); ta.focus();
  }

  function place() {
    const r = anchor.getBoundingClientRect();
    if (!r.width && el.style.top) {      // the window was made narrow and its "+" is gone: the box stays where it is, moved only as far as it takes to be in view
      const top = Math.max(8, Math.min(parseFloat(el.style.top), innerHeight - (el.scrollHeight || el.offsetHeight) - 14));
      el.style.top = top + "px"; el.style.left = Math.max(8, Math.min(parseFloat(el.style.left), innerWidth - (el.offsetWidth || 340) - 8)) + "px"; el.style.maxHeight = innerHeight - top - 14 + "px"; return;
    }
    const p = placeBox(r, el.offsetWidth || 340, el.scrollHeight || el.offsetHeight, innerWidth, innerHeight);
    el.style.maxHeight = p.maxHeight + "px"; el.style.top = p.top + "px"; el.style.left = p.left + "px"; el.dataset.side = p.side;
  }
  const away = (e) => { if (el.contains(e.target) || anchor.contains(e.target) || (e.target.closest && e.target.closest(".menu, .mm-pop"))) return; if (!api.busy()) close(false); };
  const key = (e) => {
    if (e.defaultPrevented || document.body.querySelector(".menu, .mm-pop")) return;      // a picker's list is on top: it takes the key
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { trapTab(e, el); return; }
    if (view !== "list") return;
    const all = items(), i = all.indexOf(document.activeElement), to = (j) => { e.preventDefault(); const n = all[(j + all.length) % all.length]; if (n) n.focus({ preventScroll: false }); };
    if (e.key === "ArrowDown") return to(i + 1);
    if (e.key === "ArrowUp") return to(i < 0 ? all.length - 1 : i - 1);
    if (e.key === "Home") return to(0);
    if (e.key === "End") return to(all.length - 1);
    if ((e.key === "Enter" || e.key === " ") && i > 0) { e.preventDefault(); pick(onOpen, all[i].dataset.row); }      // a row: Open (its Beside is the next Tab stop)
  };
  function close(back) {
    if (open !== api) return; open = null; stop(); el.remove();
    document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", key, true); if (globalThis.removeEventListener) globalThis.removeEventListener("resize", place);
    if (back && anchor.isConnected !== false && typeof anchor.focus === "function") anchor.focus({ preventScroll: true });
  }
  const api = { el, anchor, close, busy: () => false, refill: () => false, focusables: () => focusables(el) };
  document.body.append(el);
  document.addEventListener("pointerdown", away, true); document.addEventListener("keydown", key, true); if (globalThis.addEventListener) globalThis.addEventListener("resize", place);
  open = api;
  drawList();
  return api;
}
