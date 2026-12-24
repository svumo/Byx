// The tab "+" popover of the split view (spec 6.4, concept #split): "Create new chat" on top, then Recent (the chats not open in a window, needs-you first)
// with Open (a tab of this window) and Beside (a window of its own). Create new chat turns the same box into the quick start form: Agent | Plan, then the
// Model, Permissions, Project and Account pickers, the first message (optional), and Start beside / Start. Start sends the same v2_term_create as the
// New chat screen (lib/newChatModels.js) and hands the new chat's id to onStarted(id, beside). It keeps today's behaviour (the + list and its quick window) in the new look.
// Keyboard: arrows, Home and End move between the rows, Enter (or Space) opens the row in this window, Tab stays inside the box, Escape closes it and
// gives focus back to the "+" that opened it (a picker list open on top closes first).
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { segmented, picker, ptag, placeBox, trapTab, focusables } from "../components.js";
import { startableAccounts, accountOrDefault, baseName, projectOf } from "../lib/group.js";
import { modelKind, accountHint } from "../lib/accounts.js";
import { listFor, askList, onLists, loadChoice, saveChoice } from "../lib/modelList.js";
import { openModelMenu } from "./modelMenu.js";
import { modelsFor, modelLabel, modelStorageKey, termModel, newChatMessage, folderIssue, createStartTracker, contextChips } from "../lib/newChatModels.js";
import { readSpaces, moveChat, chatKey } from "../lib/spaces.js";
import { modeItems, startMode } from "../lib/termControls.js";
import { projColor, chatDot } from "../lib/projColor.js";
import { LOCAL_ID, whereOptions } from "../lib/machines.js";
import { remoteChoices, remoteAsk, remoteNote, remoteSave, remoteSaveModel, linkOf } from "../lib/remoteChoices.js";      // a Linked Server's own accounts, models and modes: the same choices and rules as New chat
import { winMeta } from "../lib/mux.js";
import { pendingFirst } from "../lib/termData.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
// The Claude model names the server accepts (mirrors CLAUDE_MODEL in v2/term-ops.js).
const CLAUDE_MODEL = /^(?:(?:sonnet|opus|haiku|fable|opusplan|default)(?:\[1m\])?|claude-[\w.\-]{1,50}(?:\[1m\])?)$/;
// The model this form sends for account `acc`. Before the account's list arrives, a Claude name is kept as it is (the server checks it): the built-in rows lack most of them.
function modelFor(acc, want) {
  const kind = modelKind(acc), list = listFor("", acc);
  return kind === "claude" && !list && CLAUDE_MODEL.test(want) ? want : termModel(kind, want, list);
}

let open = null;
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
 * are that Server's (lib/remoteChoices.js, the same as New chat's chips) and Start sends them; until its list has arrived they are off and say why.
 * setLayout(patch) (app.js): saves a sidebar setting. With at least one Space the form has a Space picker (lib/newChatModels.js contextChips, the same rule as New chat), and the chat that started is put in the chosen Space
 * through it (sidebar.spaces, lib/spaces.js moveChat), only after the start has worked: by its id here, by "<Server>/<id>" (chatKey) on a Linked Server.
 * A second press on the same anchor closes it. Returns { el, close } (null when it only closed).
 */
export function openAttachPopover(anchor, { ws, bus, getState, rows = [], project = "", account: winAccount = "", onOpen, onBeside, onStarted, remoteStart = null, sessionOf = () => null, setLayout = null }) {
  if (open && open.anchor === anchor) { open.close(true); return null; }
  closeQuickNew();
  const el = h("div", { class: "pop tpop", role: "dialog", "aria-label": "Attach a chat" });
  let view = "list", stop = () => {};

  // ---- the list
  function drawList() {
    view = "list"; stop(); stop = () => {}; clear(el);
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
    let account = accountOrDefault(winAccount || ls.get("byx.v2.accountPref", "")), kind = modelKind(account), mode = "agent", perm = "default", busy = false, timer = 0;
    const localLink = { origin: "", send: (m) => ws.send(m) };
    let picked = "";      // the model picked in this form (also saved): it stays when the account's list comes or is refreshed
    const savedModel = () => modelFor(account, picked || loadChoice(ls, account, modelStorageKey(kind)));
    let model = savedModel();
    let folder = projects.length && folderIssue(project, projects) ? "" : project;      // a window outside every project starts at home
    const tracker = createStartTracker();
    // The Space the chat goes into once it has started (none by default). Shown only when a Space exists; one deleted meanwhile is ignored (moveChat leaves the entries alone)
    const spacesOf = () => readSpaces((getState().sidebar || {}).spaces).spaces;
    let space = "", startSpace = "";
    const placeInSpace = (key, id) => { if (!id || !setLayout) return; const saved = (getState().sidebar || {}).spaces || [], next = moveChat(saved, key, id); if (next !== saved) setLayout({ spaces: next }); };
    const spaces = spacesOf();
    const sPick = contextChips({ spaces, space }).some((c) => c.key === "space")
      ? picker({ label: "Space", value: space, options: [{ value: "", label: "No space" }, ...spaces.map((x) => ({ value: x.id, label: x.name }))], onChange: (v) => { space = v; } }) : null;
    const permOpts = () => modeItems(perm, st.termModes, kind).filter((x) => x.value !== "plan").map((x) => ({ value: x.value, label: x.label, hint: x.hint }));
    // With a Linked Server picked the three pickers are that Server's (remoteC): a pick is remembered for that Server and is what Start sends
    let where = LOCAL_ID;
    const remoteM = () => (where === LOCAL_ID ? null : (getState().machines || []).find((m) => m.id === where) || null);
    const remoteC = () => { const m = remoteM(); return m ? remoteChoices({ machine: m, sess: sessionOf(m.id) }) : null; };
    // the model field: a button that opens the one model picker (ui/modelMenu.js)
    const mText = h("span", { class: "pkb-l" });
    const modelNow = () => { const c = remoteC(); return c && c.state === "ready" ? { link: linkOf(sessionOf((remoteM() || {}).id)), origin: c.origin, account: c.account, kind: c.kind, id: c.model } : { link: localLink, origin: "", account, kind, id: model }; };
    function drawModel() {
      const n = modelNow(), text = modelLabel(n.kind, n.id, n.link ? listFor(n.origin, n.account) : null);
      mText.textContent = text; mPick.value = n.id; mPick.setAttribute("aria-label", "Model: " + text); askList(n.link, n.account);
    }
    const mPick = h("button", { type: "button", class: "pkb", "aria-haspopup": "dialog", onClick: () => {
      const n = modelNow();
      openModelMenu(mPick, { link: n.link, account: n.account, fallback: modelsFor(n.kind), current: n.id, onPick: (v) => { if (remoteC()) remoteSaveModel(n.origin, n.account, v); else { model = picked = v; saveChoice(ls, account, v); } drawModel(); } });
    } }, mText, h("i", { class: "pkb-c", "aria-hidden": "true" }, "▾"));
    const pPick = picker({ label: "Permissions", options: permOpts(), value: perm, onChange: (v) => { const c = remoteC(); if (c) { remoteSave(c.origin, { permission: v }); return; } perm = v; } });
    const fPick = picker({ label: "Project", value: folder, onChange: (v) => { folder = v; },
      options: [{ value: "", label: "Home", hint: "your home folder" }, ...projects.map((x) => ({ value: x.path, label: x.name || baseName(x.path), dot: projColor(x.path) }))] });
    const accts = startableAccounts();      // a Copilot or Codex account whose CLI is not installed is not offered
    const acctOpts = () => (accts.length ? accts : [{ id: account, color: "" }]).map((a) => ({ value: a.id, label: a.id, dot: a.color || null, hint: accountHint(a) }));
    const aPick = picker({ label: "Account", value: account, disabled: accts.length < 2, options: acctOpts(),
      onChange: (v) => {      // another account can be another kind (Copilot, Codex, a provider): its own models and modes
        const c = remoteC(); if (c) { remoteSave(c.origin, { account: v }); applyWhere(); return; }      // a Server's account: every one of them is a Claude login, so the model list stays; its modes can differ (Auto)
        account = v; kind = modelKind(account); picked = ""; model = savedModel();
        drawModel();
        if (!permOpts().some((x) => x.value === perm)) perm = "default";
        pPick.setOptions(permOpts()); pPick.setValue(perm);
      } });
    // Where it runs (Server switching): This computer, or a connected Linked Server. On a Server the folder is one of its projects (by name) and the Model, Permissions and Account
    // pickers are that Server's own (applyWhere), off until its list has arrived.
    const wopts = st.switching && remoteStart ? whereOptions(st.machines || []) : [];
    const folderOpts = () => { const m = remoteM(); return m ? [{ value: "", label: "Home", hint: "its home folder" }, ...(m.projects || []).map((n) => ({ value: n, label: n }))] : [{ value: "", label: "Home", hint: "your home folder" }, ...projects.map((x) => ({ value: x.path, label: x.name || baseName(x.path), dot: projColor(x.path) }))]; };
    const wPick = wopts.length > 1 ? picker({ label: "Where", value: where, options: wopts.map((o) => ({ value: o.id, label: o.name, hint: o.hint, disabled: !o.ok })),
      onChange: (v) => { where = v; folder = ""; fPick.setOptions(folderOpts()); fPick.setValue(""); watch(); applyWhere(); } }) : null;
    let noted = false, lastSig = "", unwatch = () => {};
    const sigOf = (c) => (c ? c.state + (c.state === "ready" ? ":" + c.names.join(",") + ":" + c.modes.map((x) => x.value).join(",") + ":" + c.account + "/" + c.model + "/" + c.permission : "") : "");
    // The Server's list arriving (or its accounts changing) updates the pickers while the form is open
    function watch() { unwatch(); unwatch = () => {}; const m = remoteM(), sess = m ? sessionOf(m.id) : null; if (sess && typeof sess.on === "function") unwatch = sess.on(() => { if (sigOf(remoteC()) !== lastSig) applyWhere(); }); }
    function applyWhere() {
      const c = remoteC(); lastSig = sigOf(c);
      if (!c) {      // This computer: its own lists
        drawModel(); pPick.setOptions(permOpts()); pPick.setValue(perm); aPick.setOptions(acctOpts()); aPick.setValue(account);
        mPick.disabled = pPick.disabled = false; aPick.disabled = accts.length < 2;
        if (noted) { noted = false; say("", ""); }
        return;
      }
      if (c.state === "ready") {
        drawModel();
        pPick.setOptions(c.modes.map((x) => ({ value: x.value, label: x.label, hint: x.hint }))); pPick.setValue(c.permission);
        aPick.setOptions(c.names.map((n) => ({ value: n, label: n }))); aPick.setValue(c.account);
        mPick.disabled = pPick.disabled = false; aPick.disabled = c.names.length < 2;
        if (noted) { noted = false; say("", ""); }
        return;
      }
      const n = remoteNote(c), word = c.state === "waiting" ? "Waiting…" : c.state === "dropped" ? "Not connected" : "Default";      // off, with the reason in the message line
      mText.textContent = word; mPick.value = ""; mPick.disabled = true;
      for (const p of [pPick, aPick]) { p.setOptions([{ value: "", label: word }]); p.setValue(""); p.disabled = true; }
      noted = true; say("", n.text);
    }
    const field = (label, p) => h("label", { class: "tp-pk" }, h("span", null, label), p);
    const ta = h("textarea", { class: "tp-ta", rows: 3, placeholder: "First message (optional)", "aria-label": "First message (optional)" });
    const msg = h("div", { class: "tp-msg", role: "status" });
    const beside = h("button", { class: "btn", type: "button", onClick: () => start(true) }, "Start beside");
    const go = h("button", { class: "btn btn--primary", type: "button", onClick: () => start(false) }, "Start");
    el.append(
      h("div", { class: "tp-h" },
        h("button", { class: "iconbtn tp-back", type: "button", "aria-label": "Back to the list", title: "Back", onClick: () => { if (!busy) drawList(); } }, icon("chevron", 14)),
        h("b", null, "New chat"),
        h("button", { class: "iconbtn tp-x", type: "button", "aria-label": "Close", title: "Close", onClick: () => close(true) }, icon("x", 14))),
      h("div", { class: "tp-form" },
        segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, full: true, label: "Agent or Plan", onChange: (v) => { mode = v; } }),
        h("div", { class: "tp-pkg" }, wPick ? field("Where", wPick) : null, field("Model", mPick), field("Permissions", pPick), field("Project", fPick), sPick ? field("Space", sPick) : null, field("Account", aPick)),
        ta, msg, h("div", { class: "tp-acts" }, beside, go)));
    const say = (k, t) => { msg.className = "tp-msg" + (k ? " " + k : ""); msg.textContent = t; };
    const lock = (on) => { busy = on; for (const b of [go, beside, ta]) b.disabled = on; };
    function fail(t) { clearTimeout(timer); lock(false); say("err", t); ta.focus(); }
    let wantBeside = false;
    function start(b) {
      if (busy) return;
      const text = ta.value.trim();
      let name = text.replace(/\s+/g, " "); if (name.length > 40) name = name.slice(0, 40).replace(/\s\S*$/, "") + "…";
      if (remoteM()) {      // on a Linked Server: it starts there, and it opens like a chat here
        const m = remoteM(); wantBeside = b; lock(true); say("", "Starting on " + m.name + "…"); const into = space;
        remoteStart(m.id, { text, name: name || "New chat", project: folder || "~", plan: mode === "plan", ...remoteAsk(remoteC()) }).then((r) => { if (r && r.ok) { placeInSpace(chatKey({ id: r.id, loc: { id: m.id } }), into); close(false); onStarted(r.id, b); } else fail((r && r.error) || "Could not start the chat on " + m.name + "."); });
        return;
      }
      const issue = projects.length ? folderIssue(folder, projects) : ""; if (issue) { say("err", issue); return; }
      const t = tracker.begin({ text }); if (t.busy) return;
      let out; try { out = newChatMessage({ text, name: name || "New chat", account, kind, list: listFor("", account), project: folder, model, plan: mode === "plan", permission: startMode(perm, st.termModes, kind), rid: t.rid }); } catch (e) { tracker.abort(); say("err", e.message); return; }
      out.model = modelFor(account, model);      // newChatMessage checks it against the built-in rows again
      wantBeside = b; startSpace = space; lock(true); say("", "Starting…");
      timer = setTimeout(() => { if (tracker.expire()) fail("The server did not answer. Check the sidebar: the chat may have been started."); }, 20500);
      if (!ws.send(out)) { tracker.abort(); fail("Not connected to the server. Try again in a moment."); }
    }
    const offOk = bus.on("v2_term_created", (m) => {
      const w = tracker.claim(m); if (!w) return;
      const id = m.terminal && m.terminal.id; if (!id) { fail("The server did not say which chat it started"); return; }
      pendingFirst.park(id, { text: w.text });
      placeInSpace(id, startSpace);
      close(false); onStarted(id, wantBeside);
    });
    const offErr = bus.on("v2_term_error", (m) => { if (tracker.failure(m)) fail(m.error || "Could not start the chat"); });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); start(false); } });
    const offLists = onLists(() => { model = savedModel(); if (!mPick.disabled) drawModel(); });
    drawModel();
    stop = () => { clearTimeout(timer); unwatch(); offOk(); offErr(); offLists(); };
    api.busy = () => busy;
    place(); ta.focus();
  }

  function place() {
    const r = anchor.getBoundingClientRect(), p = placeBox(r, el.offsetWidth || 340, el.scrollHeight || el.offsetHeight, innerWidth, innerHeight);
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
    document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", key, true);
    if (back && anchor.isConnected !== false && typeof anchor.focus === "function") anchor.focus({ preventScroll: true });
  }
  const api = { el, anchor, close, busy: () => false, focusables: () => focusables(el) };
  document.body.append(el);
  document.addEventListener("pointerdown", away, true); document.addEventListener("keydown", key, true);
  open = api;
  drawList();
  return api;
}
