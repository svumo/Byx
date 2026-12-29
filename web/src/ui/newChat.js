// New chat (spec 6.2, concept #new / #firstrun): the page header, the hero (the 46 px lockup and "What should <project> work on?"), the full composer with
// Agent | Plan, model and account on it, and the chip row under it: where it runs, the folder, worktree, permissions (lib/newChatModels.js contextChips).
// Below: "Open chats (N running)" (lib/newChatModels.js openChatsTarget), a link straight back to the open chat tabs (the split view, st.mux, or the last chat; with
// none open, the newest chat running or needing you), shown whenever it has somewhere to go and not on the first run. Until the chat list arrives it shows from the saved
// tabs and last chat (no running count yet). Then "Pick up where you left off" (running / needs you / ready, at most 5: pickUpChats; beside the button it leaves out the
// chats the button opens and shows at most 3: pickUpBeside, build choice). Then the CLIs (ui/firstRun.js): on Byx Desktop the three cards while this computer has no
// chats yet, then a short list; on a Server's console always the short list, "CLIs on this Server"; once set up (a CLI signed in and a chat exists) one line with a
// Settings link, remembered per browser so a reload shows it at once. A new chat is always a Claude Code terminal: Start sends
// `v2_term_create` (account, folder, model, mode and the first message in one go) and opens the terminal chat it answers with.
// Plan mode starts the terminal in plan mode. What can be picked for a place, what is sent and how the wait for the answer ends live in lib/startChat.js (its NEW_CHAT rules).
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, keptChip, segmented, menu, topbar, tag, sec, card, pill } from "../components.js";
import { createComposer } from "./composer.js";
import { openFolderPicker } from "./folderPicker.js";
import { lockup, byxText } from "../lib/brand.js";
import { accountColor, baseName, projectOf } from "../lib/group.js";
import { LOCAL_ID, whereOptions, machineOf, startRefusal, switchingAvailable } from "../lib/machines.js";
import { createStartChat, picksSig, startNotice, SPACE_GONE, NEW_CHAT } from "../lib/startChat.js";
import { openModelMenu } from "./modelMenu.js";
import { folderIssue, pickUpChats, contextChips, PICK_FIRST, openChatsTarget, pickUpBeside } from "../lib/newChatModels.js";
import { transportMode } from "../lib/transport.js";
import { postJson } from "../lib/socket.js";
import { readSpaces } from "../lib/spaces.js";
import { firstRunOn, folderNeeded, noteFolderPicked, isFirstRun } from "../lib/firstRun.js";
import { createFirstRun } from "./firstRun.js";
import { termRows } from "../lib/termData.js";
import { checkSlash, toolOfKind } from "../lib/slashData.js";
import { modeLabel } from "../lib/termControls.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const store = () => { try { return globalThis.localStorage || null; } catch { return null; } };
// The chats as rows (the app's state holds the terminals; a test may hand rows in directly)
const chatsOf = (st) => (st && Array.isArray(st.sessions) ? st.sessions : termRows((st && st.v2terms) || []));
// The full first run only once the terminal list has arrived and is empty (no flash of the cards while it loads)
const firstRunNow = (st) => !!st && st.termsLoaded !== false && isFirstRun(transportMode(), chatsOf(st));

// remoteStart(machine id, ask) -> Promise<{ ok, id } | { ok: false, error }>: a chat on a Linked Server (app.js, lib/machines.js createMachines startChat).
// onProjects(list): the project list after "Add as a project" in the folder sheet made a repo outside the project folders a project (app.js puts it in the store).
// sessionOf(machine id) -> that Linked Server's session (lib/linkedServers.js session(id): listed(), accounts(), modes()) or null: its own account, model and permission mode choices.
// notice(card) (app.js: the toast corner): says why a chat did not start when the page was left by then.
// setLayout(patch): saves a sidebar setting (app.js); a chat started with a Space chosen is put in it through it (sidebar.spaces, lib/spaces.js).
export function createNewChat({ ws, bus, getState, nav, noteFor, remoteStart = null, sessionOf = () => null, onProjects = () => {}, setLayout = null, notice = () => {} }) {
  let mode = "agent", project = ls.get("byx.v2.project", "");
  const chat = createStartChat({ ws, bus, getState, rules: NEW_CHAT, remoteStart, sessionOf, setLayout, changed: () => redraw() });
  let routeKey = null, lastLink = null, lastSig = "";      // routeKey: the link that was read; null: read it again (shown again). lastLink: the same, never null after the first
  let openOn = "";      // "?tab=term": the new chat opens on its Terminal tab (Fleet's New terminal here)
  let spaceId = "";      // the Space the chat goes into once it has started (the route's, or the Space chip's); one that is not in sidebar.spaces counts as none, unless it was there on this visit (spaceGone)
  let spaceName = "";    // its name when it was last listed
  let whereName = "";    // its name when it was last listed, for the Where chip once it is not
  const spacesOf = (st) => readSpaces(st && st.sidebar && st.sidebar.spaces).spaces;
  const spaceNow = (st) => (spacesOf(st).some((x) => x.id === spaceId) ? spaceId : "");
  const spaceGone = (st) => !!(spaceId && spaceName && !spaceNow(st));      // deleted while the page was on it: the page says so and Start is refused until another, or No space, is picked
  let where = LOCAL_ID;      // the "where" chip (Server switching on): This computer, or a Linked Server (lib/machines.js). Back to This computer each time New session opens, unless a message waits in the composer
  let remoteProject = "";    // with a Linked Server picked: one of its projects by name ("" = its home folder). Its folders are its own, never this computer's
  const slashTool = () => (where === LOCAL_ID ? toolOfKind(chat.picks(LOCAL_ID).kind) : "claude");      // a Linked Server starts its own default, a Claude Code terminal

  const title = h("h1", { class: "hero-title" });
  const composer = createComposer({
    hero: true, atButton: true, placeholder: "Describe a task. Paste or drop screenshots and files. Type @ for a project or skill, / for commands.",
    slashTool: () => slashTool(),      // the / button and menu, as in a chat: the commands and skills of the tool this chat will start (a picked one goes at the start of the first message)
    onFlash: (k, t) => flash(k, t),
    attachTo: () => (where === LOCAL_ID ? { project: project || null } : null),      // the Attach sheet: the picked project, or everywhere (a Linked Server's attachments are its own)
    // Files are uploaded before the chat exists ("new"); the engine moves them into the chat's folder when it is made. A Linked Server takes pictures only:
    // its chats are started over that Server's own socket, and an upload to it is not built yet.
    uploadTo: () => (where === LOCAL_ID ? "new" : null),
    noFilesWhy: () => "Files can't be sent to a chat on a Linked Server yet. Pictures can: paste or attach them.",
    onSend: (p) => start(p),
  });
  const ctxRow = h("div", { class: "hero-ctx chipsrow", role: "group", "aria-label": "Where this chat works" });
  const pickLine = h("p", { class: "nc-pick", role: "status" });      // Desktop's first chat: "Pick the folder this chat works in first." until one is chosen
  const noteLine = h("p", { class: "nc-pick", role: "status" });      // "That Server is no longer linked. Pick where the chat runs.", or the same for a Space (SPACE_GONE)
  const msg = h("div", { class: "hero-msg", role: "status" });
  const pickUp = h("section", { class: "recent nc-pickup", "aria-label": "Pick up where you left off" });
  const openRow = h("div", { class: "nc-open-row" });      // "Open chats (N running)": back to the open chat tabs (drawOpen)
  // Byx Desktop only (lib/firstRun.js): the CLI cards and accounts under the composer, and the first chat needs a folder picked on purpose.
  // A Server's console keeps its default folder and shows only the short list of the Server's own CLIs.
  const desktop = firstRunOn(transportMode());
  const firstRun = createFirstRun({ nav, onProjects, where: desktop ? "this computer" : "this Server", compact: () => !desktop || !firstRunNow(getState()), chats: () => chatsOf(getState()), loaded: () => { const st = getState(); return !st || st.termsLoaded !== false; } });
  const ncBody = h("div", { class: "nc-body" });
  composer.dropOn(ncBody);      // files dropped anywhere on the page are attached to the first message
  const el = h("section", { class: "newchat", "aria-label": "New chat" }, topbar({ title: "New chat" }), put(ncBody,
    h("div", { class: "hero" }, lockup(46), title, h("div", { class: "nc-comp" }, composer.el, ctxRow, pickLine, noteLine, msg)), openRow, pickUp, firstRun.el));

  function flash(kind, text) { msg.className = "hero-msg " + kind; msg.textContent = text; }

  // While a start waits the Send button is off and "Starting…" shows; a failure of any kind (an error answer, a lost socket, no answer in time) gives the button
  // back and leaves the typed text and images exactly where they were. Only a success clears the composer.
  const onStart = {
    busy: (t) => flash("", t),
    refused: (t) => flash("err", t),
    waiting(t) { composer.setBusy(true); flash("", t); },
    failed(t) {
      const why = t || "Could not start the chat.";
      composer.setBusy(false); flash("err", why);
      if (away) notice(startNotice(why, composer.hasContent() ? "Your message is still in New chat." : ""));
    },
    crashed: (t) => onStart.failed(t),
    started(id) {
      spaceId = spaceName = "";      // started: the next New chat starts from its own link, not from this visit's chip
      composer.clear(); composer.setBusy(false); flash("", "");
      if (location.hash.startsWith("#/new")) location.hash = "#/sessions/" + encodeURIComponent(id) + openOn;      // the chat is already in the sidebar if you moved on meanwhile
    },
  };
  function start({ text, images, files = [] }) {
    if (chat.busy()) { flash("", "Still starting your chat, one moment…"); return; }
    const st = getState(), ask = { text, images, plan: mode === "plan", space: spaceNow(st) };
    const sc = checkSlash(slashTool(), text, { images: (images || []).length, files: (files || []).length });      // a first message that is a /command the chat cannot run (lib/slashData.js), as in a chat
    if (!sc.ok) { flash("err", sc.why); return; }
    if (where !== LOCAL_ID) {
      if (files.length) { flash("err", "Files can't be sent to a chat on a Linked Server yet. Remove them, or pick This computer."); return; }
      if (heldNow(st)) { flash("err", heldWhy(st)); redraw(); return; }
      if (spaceGone(st)) { flash("err", SPACE_GONE); redraw(); return; }
      chat.start(where, { ...ask, project: remoteProject }, onStart); return;
    }
    if (folderNeeded(transportMode(), store())) { flash("err", "Pick the folder this chat works in first."); pickFolder(); return; }      // this computer's first chat needs a folder picked on purpose
    if (spaceGone(st)) { flash("err", SPACE_GONE); redraw(); return; }
    chat.start(LOCAL_ID, { ...ask, files, project }, onStart);
  }

  const modelChip = keptChip();      // one element for good: the model menu hangs from it, and the chips are redrawn while it is open (a list arriving does)
  function drawChips() {
    const c = composer.chipsEl; clear(c);
    if (where !== LOCAL_ID) { drawRemoteChips(c); return; }      // a Linked Server: its own accounts and models (this computer's are not that Server's)
    const p = chat.picks(LOCAL_ID); p.ask();
    put(c,      // put, not append: append writes a null slot as the text "null"
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }),
      h("span", { class: "grow" }),
      modelChip({ label: [p.label, " ", icon("chevron", 12)], onClick: (at) => openModelMenu(at, { ...chat.picks(LOCAL_ID).modelMenu(), onPick: (v) => { p.pick({ model: v }); redraw(); } }), title: "Model" }),
      p.accounts.length > 1
        ? chip({ label: [p.account, " ", icon("chevron", 12)], dot: accountColor(p.account), title: "The login for this chat (a Claude, GitHub Copilot or OpenAI Codex account). It stays fixed for the whole chat.",
          onClick: (e) => menu(e.currentTarget, p.accounts.map((a) => ({ ...a, selected: p.account === a.value })), (it) => { p.pick({ account: it.value }); redraw(); }) })
        : null);
  }

  // The Server picked on the Where chip, or named by the link, is not in the machine list: Where stays on it and Start says why, until a place is picked. It never goes back to This computer by itself.
  // Switching off: the note says so. Its list not here yet: the plain "not connected" state. The list is here without it: no longer linked, on a line of its own (the quick start form's words)
  const heldNow = (st) => where !== LOCAL_ID && !(st.switching && machineOf(st.machines, where));
  const unlinked = (st) => heldNow(st) && !!st.switching && st.machinesLoaded !== false;
  const heldNote = (st) => (st.switching ? "That Server is not connected" : "Server switching is off");
  const heldWhy = (st) => (unlinked(st) ? startRefusal(null) : st.switching ? "That Server is not connected, so a chat can't start there." : "Server switching is off, so a chat can't start there.");
  // A Server's accounts get a neutral dot: this computer's colour for a same-named account would suggest the same login
  const SERVER_DOT = "var(--tx3)";
  // A one-line note in the chip row (disabled): the text is cut with an ellipsis, never wider than the row; the full words are the title
  const noteChip = (text, title) => chip({ label: [h("span", { class: "chip-t" }, text)], title, disabled: true });
  function drawRemoteChips(c) {
    const st = getState(), p = chat.picks(where, st);      // null: heldNow
    const seg = segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }), grow = h("span", { class: "grow" });
    if (!p) { put(c, seg, grow, unlinked(st) ? null : noteChip(heldNote(st), heldWhy(st))); return; }
    if (p.state !== "ready") { put(c, seg, grow, noteChip(p.note.text, p.note.title)); return; }      // Waiting is only for a Server that is connecting; a dropped one says so
    p.ask();
    put(c, seg, grow,
      modelChip({ label: [p.label, " ", icon("chevron", 12)], title: "Model", onClick: (at) => openModelMenu(at, { ...p.modelMenu(), onPick: (v) => { p.pick({ model: v }); redraw(); } }) }),
      p.accounts.length > 1
        ? chip({ label: [p.account, " ", icon("chevron", 12)], dot: SERVER_DOT, title: "The login on " + p.name + " for this chat. It stays fixed for the whole chat.",
          onClick: (e) => menu(e.currentTarget, p.accounts.map((a) => ({ ...a, dot: SERVER_DOT, selected: a.value === p.account })), (it) => { p.pick({ account: it.value }); redraw(); }) })
        : chip({ label: [p.account], dot: SERVER_DOT, title: "The login on " + p.name + " for this chat." }));
  }
  // The permission mode a new chat starts in: remembered on this device; Asks first unless changed. Only modes the server offers (bypass needs BYX_ALLOW_BYPASS=1).
  function permMenu(anchor, title, p) {
    menu(anchor, [{ title }, ...p.modes], (it) => { p.pick({ permission: it.value }); redraw(); });
  }
  function drawCtx(st) {
    clear(ctxRow);
    const need = folderNeeded(transportMode(), store());
    pickLine.textContent = need ? PICK_FIRST : ""; pickLine.hidden = !need;
    const away = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null;
    const proj = projectOf(project, st.projects), issue = st.projects.length ? folderIssue(project, st.projects) : "";     // a folder from an older visit that is not a project: said here, not at the first failed Start
    const spaces = spacesOf(st), listed = spaces.find((x) => x.id === spaceId), lost = spaceGone(st); if (listed) spaceName = listed.name;
    // Why Start would be refused. Once Start was pressed the line under the chips (msg) says it instead: never twice, and not after the Server or the Space is back
    const why = unlinked(st) ? startRefusal(null) : lost ? SPACE_GONE : "", said = msg.textContent;
    noteLine.textContent = said === why ? "" : why; noteLine.hidden = !noteLine.textContent; if (said !== why && [startRefusal(null), SPACE_GONE].includes(said)) flash("", "");
    const chips = contextChips({ mode: transportMode(), switching: st.switching, folderNeeded: need, folder: proj ? proj.name : project ? baseName(project) : "", spaces, space: spaceNow(st) });
    const [mc, fc, wc] = ["machine", "folder", "worktree"].map((k) => chips.find((c) => c.key === k)), sc = chips.find((c) => c.key === "space");
    const spaceChip = sc || lost ? tag(lost ? "Space: " + spaceName : sc.label, { warn: lost, title: "The Space this chat goes into once it has started", onClick: (e) => spaceMenu(e.currentTarget, spaces) }) : null;
    if (heldNow(st)) { put(ctxRow, whereChip(st, mc), spaceChip); return; }      // only Where and the Space, no folder of this computer
    if (away) {      // a Linked Server: its own folders and permission modes
      const p = chat.picks(where, st);
      put(ctxRow, whereChip(st, mc), remoteFolderChip(away), spaceChip,
        p.state === "ready" ? tag("Permissions: " + modeLabel(p.permission), { title: "The permission mode a new chat on " + away.name + " starts in (Plan starts in plan mode).", onClick: (e) => permMenu(e.currentTarget, "Start new chats on " + p.name + " in", p) }) : null);
      return;
    }
    put(ctxRow,
      whereChip(st, mc),
      tag(fc.label, { warn: fc.warn, title: project || "Your home folder", onClick: () => pickFolder() }),
      spaceChip,
      issue ? h("span", { class: "hero-msg err", role: "alert" }, issue) : null,
      tag(wc.label, { title: "Run in a separate git worktree. Not available from this screen yet." }),
      tag("Permissions: " + modeLabel(chat.picks(LOCAL_ID, st).permission), { title: "The permission mode a new chat starts in (Plan starts in plan mode). The mode chip in the chat changes it later.", onClick: (e) => permMenu(e.currentTarget, "Start new chats in", chat.picks(LOCAL_ID, st)) }));
  }
  function spaceMenu(anchor, spaces) {
    menu(anchor, [{ title: "Space" }, { label: "No space", value: "", selected: !spaceNow(getState()) && !spaceGone(getState()) }, ...spaces.map((x) => ({ label: x.name, value: x.id, selected: x.id === spaceNow(getState()) }))], (it) => { spaceId = it.value; spaceName = it.value ? it.label : ""; redraw(); });
  }
  // Where the chat runs: "On the Server" on a Server's console; on Desktop This computer, a menu of This computer and the Linked Servers when Server switching is on.
  function whereChip(st, mc) {
    const m = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null;
    const held = heldNow(st); if (m) whereName = m.name;
    if (!mc.menu && !held) return tag(mc.label, { title: "Where the chat runs." });
    return tag(h("span", { class: "tag-l" }, m ? m.name : held ? whereName || "That Server" : mc.label), { title: "Where the chat runs.",      // tag-l: a long Server name is cut with … inside its tag, never wider than the row
      onClick: (e) => menu(e.currentTarget, [{ title: "Where the chat runs" }, ...whereOptions(getState().machines).map((o) => (o.ok ? { label: o.name, value: o.id, hint: o.hint, selected: o.id === where } : { note: o.name + " · " + o.hint }))],
        (it) => { if (it.value !== where) { remoteProject = ""; whereName = ""; } where = it.value; flash("", ""); redraw(); }) });
  }
  // The folder on a Linked Server: its home folder or one of the projects it lists (names only; the Server turns a name into its own path). One it no longer lists stays: the start is refused with that reason (lib/linkedServers.js), never moved to the home folder
  function remoteFolderChip(m) {
    return tag(h("span", { class: "tag-l" }, "Folder: " + (remoteProject || "Home folder")), { title: "The folder on " + m.name + " the chat runs in",
      onClick: (e) => menu(e.currentTarget, [{ title: "Folder on " + m.name }, { label: "Home folder", value: "~", selected: !remoteProject }, ...m.projects.map((p) => ({ label: p, value: p, selected: p === remoteProject }))],
        (it) => { remoteProject = it.value === "~" ? "" : it.value; redraw(); }) });
  }
  // "Pick up where you left off": the chats running, needing you or ready (lib/newChatModels.js pickUpChats), each opening its chat
  function drawPickUp(rows) {
    clear(pickUp); pickUp.hidden = !rows.length;
    if (!rows.length) return;
    pickUp.append(sec("Pick up where you left off"), card(rows.map((r) => h("a", { class: "li nc-pu", href: "#/sessions/" + encodeURIComponent(r.id) },
      h("div", { class: "li-t" }, h("b", null, r.title), h("small", null, r.sub)), pill(r.pill, r.word))), { list: true }));
  }
  // The Open chats button: a plain link to the chat; app.js keeps the split view, so its tabs (or the phone's chat tabs) show around it. Before the chat list arrives it
  // is built from the saved tabs and last chat (loaded: false), and checked against the real list once that arrives.
  const targetOf = (st) => (firstRunNow(st) ? null : openChatsTarget({ mux: st.mux, last: ls.get("byx.v2.last", ""), sessions: chatsOf(st), loaded: st.termsLoaded !== false }));
  function drawOpen(t) {
    clear(openRow); openRow.hidden = !t;
    if (t) openRow.append(h("a", { class: "btn btn--primary nc-open", href: "#/sessions/" + encodeURIComponent(t.id) }, t.label));
  }
  const pickUpRows = (st, t) => pickUpBeside(pickUpChats(chatsOf(st), { projects: st.projects, max: t ? Infinity : undefined }), t);      // beside the button: cut after the open chats are left out
  function pickFolder() {
    const st = getState();
    // A repo outside every project folder typed in the sheet: remembered on the server as an extra project (Settings › Project folders), then picked as its path
    const onAdd = async (p) => {
      const r = await postJson("/api/projects/folders", { op: "add-extra", path: p });
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || "Could not add that folder." };
      if (Array.isArray(r.projects)) onProjects(r.projects);
      return { ok: true, path: (r.project && r.project.path) || r.path || p };
    };
    openFolderPicker({ projects: st.projects, projectsOnly: true, onAdd, current: folderIssue(project, st.projects) ? "" : project, onPick: (p) => { project = p; ls.set("byx.v2.project", p); noteFolderPicked(store()); flash("", ""); redraw(); composer.focus(); } });
  }
  function redraw() { lastSig = ""; const st = getState(), t = targetOf(st); drawTitle(st); drawChips(); drawCtx(st); drawOpen(t); drawPickUp(pickUpRows(st, t)); }
  function drawTitle(st) {
    const proj = projectOf(project, st.projects);
    title.replaceChildren(...byxText("What should " + (proj ? proj.name : project ? baseName(project) : "Byx") + " work on?"));      // every Byx in the font, including a project that has the name in it
  }

  let away = false;      // left for another screen: the CLI list asks again when New chat is shown again
  return {
    el, composer,
    hide() { away = true; if (composer.stopVoice) composer.stopVoice(); },      // leaving New chat ends a voice recording
    update(st) {
      if (away) { away = false; routeKey = null; firstRun.reopen(); }      // shown again: read the link again, even when it is the same one (a Space or folder picked on the chip last visit is kept only while a message waits)
      const key = "new:" + (st.route.project || "") + ":" + (st.route.fresh || "") + ":" + (st.route.on || "") + ":" + (st.route.tab || "") + ":" + (st.route.space || "");
      if (key !== routeKey) {
        // With a message still in the composer Where, the folder and the Space stay as they are, also when that Server, folder or Space is gone meanwhile (heldNow, folderIssue, spaceGone).
        // Only a new link that names another place moves them; one that names just a Space moves the Space
        const again = key === lastLink, stay = composer.hasContent() && (again || !(st.route.on || st.route.project));
        routeKey = lastLink = key; composer.stopVoice(); if (!stay || (!again && st.route.space)) { spaceId = st.route.space || ""; spaceName = ""; }
        const far = !!st.route.on;      // on=<Server>: the link's project is a project NAME on that Server (its own folders), never a folder on this computer
        if (stay) { /* the folder stays */ }
        else if (far) { if (st.route.fresh && !desktop) { project = ""; ls.set("byx.v2.project", ""); } }
        else if (st.route.project) { project = st.route.project; ls.set("byx.v2.project", project); noteFolderPicked(store()); } else if (st.route.fresh && !desktop) { project = ""; ls.set("byx.v2.project", ""); }
        if (!stay) { where = st.route.on && (st.switching || switchingAvailable(transportMode())) ? st.route.on : LOCAL_ID; whereName = ""; remoteProject = where !== LOCAL_ID && st.route.project ? st.route.project : ""; }
        openOn = st.route.tab === "term" ? "?tab=term" : ""; composer.focus();
        if (spaceNow(st) && !st.route.project && where === LOCAL_ID && !(stay && (again || project))) pickFolder();      // from a Space: no folder came with the link, so the folder list opens at once (a Linked Server has its own Folder chip)
      }      // New session starts in the default folder (Byx Desktop: in the last folder used, spec 9)
      if (st.conn !== "open") chat.lost();
      const target = targetOf(st), rows = pickUpRows(st, target);
      const here = chat.picks(LOCAL_ID, st), rsig = where !== LOCAL_ID ? picksSig(chat.picks(where, st)) : "";      // a Linked Server's list arriving (or its accounts changing) redraws the chips
      const sig = [here.label, key, project, here.account, mode, here.model, here.permission, rsig, here.accounts.length, st.projects.length, folderNeeded(transportMode(), store()), where, heldNow(st) ? heldWhy(st) : "", spaceNow(st), spaceGone(st), spacesOf(st).map((x) => x.id + ":" + x.name).join(","), remoteProject, st.switching ? (st.machines || []).map((m) => m.id + ":" + m.name + ":" + m.status + ":" + m.projects.length).join(",") : "",
        firstRunNow(st), st.termsLoaded !== false, chatsOf(st).length > 0, target ? target.id + ":" + target.label : "", rows.map((r) => r.id + ":" + r.status + ":" + r.title + ":" + r.sub).join(",")].join("|");
      if (firstRun && sig !== lastSig) firstRun.redraw();      // the accounts row follows the account table; the cards turn into the short list once there is a chat
      if (sig === lastSig) return;               // nothing this screen shows changed: don't rebuild (keeps open menus anchored)
      lastSig = sig; drawTitle(st); drawChips(); drawCtx(st); drawOpen(target); drawPickUp(rows);
    },
    focus: () => composer.focus(),
    nav,
  };
}
