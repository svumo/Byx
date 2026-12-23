// New chat (spec 6.2, concept #new / #firstrun): the page header, the hero (the 46 px lockup and "What should <project> work on?"), the full composer with
// Agent | Plan, model and account on it, and the chip row under it: where it runs, the folder, worktree, permissions (lib/newChatModels.js contextChips).
// Below: "Open chats (N running)" (lib/newChatModels.js openChatsTarget), a link straight back to the open chat tabs (the split view, st.mux, or the last chat; with
// none open, the newest chat running or needing you), shown whenever it has somewhere to go and not on the first run. Until the chat list arrives it shows from the saved
// tabs and last chat (no running count yet). Then "Pick up where you left off" (running / needs you / ready, at most 5: pickUpChats; beside the button it leaves out the
// chats the button opens and shows at most 3: pickUpBeside, build choice). Then the CLIs (ui/firstRun.js): on Byx Desktop the three cards while this computer has no
// chats yet, then a short list; on a Server's console always the short list, "CLIs on this Server"; once set up (a CLI signed in and a chat exists) one line with a
// Settings link, remembered per browser so a reload shows it at once. A new chat is always a Claude Code terminal: Start sends
// `v2_term_create` (account, folder, model, mode and the first message in one go) and opens the terminal chat it answers with.
// Plan mode starts the terminal in plan mode. The model choices and the message shape live in lib/newChatModels.js.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, keptChip, segmented, menu, topbar, tag, sec, card, pill } from "../components.js";
import { createComposer } from "./composer.js";
import { openFolderPicker } from "./folderPicker.js";
import { lockup, byxText } from "../lib/brand.js";
import { startableAccounts, accountColor, accountOrDefault, baseName, projectOf } from "../lib/group.js";
import { modelKind, accountHint } from "../lib/accounts.js";
import { LOCAL_ID, whereOptions, machineOf, startRefusal, switchingAvailable } from "../lib/machines.js";
import { listFor, askList, onLists, loadChoice, saveChoice } from "../lib/modelList.js";
import { openModelMenu } from "./modelMenu.js";
import { modelsFor, modelStorageKey, termModel, modelLabel as labelOf, newChatMessage, folderIssue, createStartTracker, pickUpChats, contextChips, PICK_FIRST, openChatsTarget, pickUpBeside } from "../lib/newChatModels.js";
import { transportMode } from "../lib/transport.js";
import { postJson } from "../lib/socket.js";
import { readSpaces, moveChat, chatKey } from "../lib/spaces.js";
import { firstRunOn, folderNeeded, noteFolderPicked, isFirstRun } from "../lib/firstRun.js";
import { createFirstRun } from "./firstRun.js";
import { termRows, pendingFirst } from "../lib/termData.js";
import { checkSlash, toolOfKind } from "../lib/slashData.js";
import { modeItems, modeLabel, startMode } from "../lib/termControls.js";      // the Permissions chip: the same choices as a chat's mode chip
import { remoteChoices, remoteAsk, remoteNote, remoteSave, remoteSaveModel, linkOf } from "../lib/remoteChoices.js";      // a Linked Server's own accounts, models and modes, and the picks kept per Server

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const store = () => { try { return globalThis.localStorage || null; } catch { return null; } };
// The chats as rows (the app's state holds the terminals; a test may hand rows in directly)
const chatsOf = (st) => (st && Array.isArray(st.sessions) ? st.sessions : termRows((st && st.v2terms) || []));
// The full first run only once the terminal list has arrived and is empty (no flash of the cards while it loads)
const firstRunNow = (st) => !!st && st.termsLoaded !== false && isFirstRun(transportMode(), chatsOf(st));

// remoteStart(machine id, ask) -> Promise<{ ok, id } | { ok: false, error }>: a chat on a Linked Server (app.js, lib/machines.js createMachines startChat).
// onProjects(list): the project list after "Add as a project" in the folder sheet made a repo outside the project folders a project (app.js puts it in the store).
// sessionOf(machine id) -> that Linked Server's session (lib/linkedServers.js session(id): listed(), accounts(), modes()) or null: its own account, model and permission mode choices.
// setLayout(patch): saves a sidebar setting (app.js); a chat started with a Space chosen is put in it through it (sidebar.spaces, lib/spaces.js).
export function createNewChat({ ws, bus, getState, nav, noteFor, remoteStart = null, sessionOf = () => null, onProjects = () => {}, setLayout = null }) {
  // The account is one of the person's own Claude config folders (accounts.js); the choice is theirs and stays fixed for the whole chat.
  let mode = "agent", pref = ls.get("byx.v2.accountPref", ""), project = ls.get("byx.v2.project", "");
  const pick = () => accountOrDefault(pref);
  let account = pick();
  let routeKey = null, lastSig = "";
  let openOn = "";      // "?tab=term": the new chat opens on its Terminal tab (Fleet's New terminal here)
  let spaceId = "";      // the Space the chat goes into once it has started (the route's, or the Space chip's); one that is not in sidebar.spaces counts as none
  let startSpace = "";   // the Space of the start that is waiting for its answer
  let linkOn = "";       // the Linked Server the link named (on=): Where stays on it while it is off, offline or not listed yet, and Start says why. Only a Server that is no longer linked at all sends the chat to This computer
  let unlinkedNote = ""; // the one line on the screen when that happened
  const spacesOf = (st) => readSpaces(st && st.sidebar && st.sidebar.spaces).spaces;
  const spaceNow = (st) => (spacesOf(st).some((x) => x.id === spaceId) ? spaceId : "");
  /** Put the chat that has just started (its Space key: its id here, "<Server>/<id>" on a Linked Server) in the Space chosen when it was sent. */
  function placeInSpace(key, id) {
    if (!id || !setLayout) return;
    const saved = (getState().sidebar || {}).spaces || [], next = moveChat(saved, key, id);
    if (next !== saved) setLayout({ spaces: next });      // unchanged: the Space was deleted meanwhile
  }
  let where = LOCAL_ID;      // the "where" chip (Server switching on): This computer, or a Linked Server (lib/machines.js). Back to This computer each time New session opens
  let remoteProject = "";    // with a Linked Server picked: one of its projects by name ("" = its home folder). Its folders are its own, never this computer's
  const kind = () => modelKind(account);      // the model list follows the account's tool: Claude aliases, Copilot's models, Codex's own default
  const modelKey = () => modelStorageKey(kind());
  const localLink = { origin: "", send: (m) => ws.send(m) };
  const modelListNow = () => listFor("", account);      // the account's own list, once the Server has sent it
  const modelId = () => termModel(kind(), loadChoice(ls, account, modelKey()), modelListNow());
  const modelLabel = () => labelOf(kind(), modelId(), modelListNow());
  const slashTool = () => (where === LOCAL_ID ? toolOfKind(kind()) : "claude");      // a Linked Server starts its own default, a Claude Code terminal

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
  const noteLine = h("p", { class: "nc-pick", role: "status" });      // "That Server is no longer linked, so this chat starts on This computer in the default folder."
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

  // One start at a time (lib/newChatModels.js createStartTracker): the create carries a request id of its own and only the answer with that id opens a chat.
  // While it waits the Send button is off and "Starting…" shows; a failure of any kind (an error answer, a lost socket, no answer in time) gives the button
  // back and leaves the typed text and images exactly where they were. Only a success clears the composer.
  const tracker = createStartTracker();
  let settling = false, giveUp = 0;
  function ended(failText) { clearTimeout(giveUp); settling = false; composer.setBusy(false); if (failText) flash("err", failText); }

  function start({ text, images, files = [] }) {
    if (settling) { flash("", "Still starting your chat, one moment…"); return; }
    const st = getState();
    let name = text.replace(/\s+/g, " ").trim();
    if (name.length > 40) name = name.slice(0, 40).replace(/\s\S*$/, "") + "…";
    const sc = checkSlash(slashTool(), text, { images: (images || []).length, files: (files || []).length });      // a first message that is a /command the chat cannot run (lib/slashData.js), as in a chat
    if (!sc.ok) { flash("err", sc.why); return; }
    if (where !== LOCAL_ID) { if (files.length) { flash("err", "Files can't be sent to a chat on a Linked Server yet. Remove them, or pick This computer."); return; } startRemote(st, { text, images, name }); return; }
    if (folderNeeded(transportMode(), store())) { flash("err", "Pick the folder this chat works in first."); pickFolder(); return; }      // this computer's first chat needs a folder picked on purpose
    const issue = st.projects.length ? folderIssue(project, st.projects) : "";
    if (issue) { flash("err", issue); return; }
    account = pick();
    const b = tracker.begin({ text, images, files });
    if (b.busy) { flash("", "Still starting your chat, one moment…"); return; }
    let out; try { out = newChatMessage({ text, images, files, name, account, kind: kind(), list: modelListNow(), project, model: modelId(), plan: mode === "plan", permission: startPerm(), rid: b.rid }); } catch (e) { tracker.abort(); flash("err", e.message); return; }
    composer.setBusy(true); flash("", "Starting…"); startSpace = spaceNow(st);
    giveUp = setTimeout(() => { if (tracker.expire()) ended("The server did not answer. Check the sidebar before trying again: the chat may have been started."); }, 20500);
    if (!ws.send(out)) { tracker.abort(); ended("Not connected to the server. Try again in a moment."); }
  }
  // A chat on a Linked Server: sent over that Server's own socket (lib/linkedServers.js), in its home folder or one of its projects, with the account, model and permission
  // mode picked from that Server's own lists (this computer's accounts are not that Server's; the picks are remembered per Server on this device). The same words as a start on one of its ssh hosts when it can't.
  function startRemote(st, { text, images, name }) {
    const m = st.switching ? machineOf(st.machines, where) : null, no = m || !heldNow() ? startRefusal(m, "", !!remoteStart) : heldWhy(st);      // a link's Server that is off, offline or not listed yet: the same words as an offline one
    if (no || !m || !remoteStart) { flash("err", no || "That Server can't start chats."); return; }
    settling = true; composer.setBusy(true); flash("", "Starting on " + m.name + "…");
    const intoSpace = spaceNow(st);
    remoteStart(m.id, { text, images, name, project: remoteProject, plan: mode === "plan", ...remoteAsk(remoteChoices({ machine: m, sess: sessionOf(where) })) }).then((r) => {
      if (!r.ok) { ended(r.error); return; }
      placeInSpace(chatKey({ id: r.id, loc: { id: m.id } }), intoSpace); spaceId = "";
      composer.clear(); ended(); flash("", "");
      if (location.hash.startsWith("#/new")) location.hash = "#/sessions/" + encodeURIComponent(r.id) + openOn;
    }, () => ended("Could not start the chat on " + m.name + "."));
  }
  // The server answers a create with v2_term_created (the app has already added the terminal to its list by now).
  onLists(() => redraw());      // an account's model list arrived or was refreshed
  bus.on("v2_term_created", (m) => {
    const w = tracker.claim(m); if (!w) return;                         // not the answer to a start this screen is waiting for
    const id = m.terminal && m.terminal.id; if (!id) { ended("The server did not say which terminal it started"); return; }
    settling = true; clearTimeout(giveUp);
    placeInSpace(id, startSpace); startSpace = ""; spaceId = "";      // started: the next New chat starts from its own link, not from this visit's chip
    pendingFirst.park(id, { text: w.text, images: (w.images || []).length, files: (w.files || []).length });      // the chat shows it at once as the person's bubble, "sending…", until the transcript has it
    const to = "#/sessions/" + encodeURIComponent(id) + openOn;
    composer.clear(); ended(); flash("", "");
    if (location.hash.startsWith("#/new")) location.hash = to;      // the chat is already in the sidebar if you moved on meanwhile
  });
  bus.on("v2_term_error", (m) => { if (tracker.failure(m)) ended(m.error || "Could not start the chat"); });

  const modelChip = keptChip();      // one element for good: the model menu hangs from it, and the chips are redrawn while it is open (a list arriving does)
  function drawChips() {
    const c = composer.chipsEl; clear(c);
    account = pick();
    if (where === LOCAL_ID) askList(localLink, account); else { const s = sessionOf(where), c = remoteNow(getState()).c; if (c && c.state === "ready") askList(linkOf(s), c.account); }
    const accounts = startableAccounts();      // not a Copilot or Codex account whose CLI is not installed (Settings › Accounts says how to install it)
    if (where !== LOCAL_ID) { drawRemoteChips(c); return; }      // a Linked Server: its own accounts and models (this computer's are not that Server's)
    put(c,      // put, not append: append writes a null slot as the text "null"
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }),
      h("span", { class: "grow" }),
      modelChip({ label: [modelLabel(), " ", icon("chevron", 12)], onClick: (at) => openModelMenu(at, { link: localLink, account, fallback: modelsFor(kind()), current: modelId(), onPick: (v) => { saveChoice(ls, account, v); redraw(); } }), title: "Model" }),
      accounts.length > 1
        ? chip({ label: [account, " ", icon("chevron", 12)], dot: accountColor(account), title: "The login for this chat (a Claude, GitHub Copilot or OpenAI Codex account). It stays fixed for the whole chat.",
          onClick: (e) => menu(e.currentTarget, accounts.map((a) => ({ label: a.id, dot: a.color, selected: account === a.id, value: a.id, hint: accountHint(a) })), (it) => { pref = it.value; ls.set("byx.v2.accountPref", pref); account = pick(); redraw(); }) })
        : null);
  }

  // A Linked Server's choices (lib/remoteChoices.js): its own accounts (all Claude logins, never looked up in this computer's table), the models for them and its modes, held to
  // what its v2_term_list says now. Picks are remembered per Server (by its address) on this device. The same words and rules as the split view's quick start form.
  const remoteNow = (st) => { const m = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null; return { m, c: m ? remoteChoices({ machine: m, sess: sessionOf(where) }) : null }; };
  // The Server the link named is not in the machine list: Where stays on it (no name to show: it is not listed). With Server switching off the note says so; with it on (its list not here yet) it is the plain "not connected" state
  const heldNote = (st) => (st.switching ? "That Server is not connected" : "Server switching is off");
  const heldWhy = (st) => (st.switching ? "That Server is not connected, so a chat can't start there." : "Server switching is off, so a chat can't start there.");
  const UNLINKED_NOTE = "That Server is no longer linked, so this chat starts on This computer in the default folder.";
  const heldNow = () => !!linkOn && where === linkOn;
  // After the link is read, and each time the Servers change: a Server that is no longer linked at all (switching on, its list loaded, it is not in it) sends the chat to This computer in the default folder, and the screen says so
  function settleLink(st) {
    if (!heldNow() || !st.switching || st.machinesLoaded === false || machineOf(st.machines, linkOn)) return;
    where = LOCAL_ID; remoteProject = ""; project = ""; linkOn = ""; unlinkedNote = UNLINKED_NOTE;      // this screen's folder only: the folder saved from the last visit (byx.v2.project) is left alone
  }
  // A Server's accounts get a neutral dot: this computer's colour for a same-named account would suggest the same login
  const SERVER_DOT = "var(--tx3)";
  // A one-line note in the chip row (disabled): the text is cut with an ellipsis, never wider than the row; the full words are the title
  const noteChip = (text, title) => chip({ label: [h("span", { class: "chip-t" }, text)], title, disabled: true });
  function drawRemoteChips(c) {
    const st = getState(), { m, c: p } = remoteNow(st);      // the Server is in the machine list: the Where chip sends the console back to This computer when it is not
    const seg = segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }), grow = h("span", { class: "grow" });
    if (!p) { put(c, seg, grow, heldNow() ? noteChip(heldNote(st), heldWhy(st)) : null); return; }
    if (p.state !== "ready") { const n = remoteNote(p); put(c, seg, grow, noteChip(n.text, n.title)); return; }      // Waiting is only for a Server that is connecting; a dropped one says so
    put(c, seg, grow,
      modelChip({ label: [labelOf(p.kind, p.model, listFor(p.origin, p.account)), " ", icon("chevron", 12)], title: "Model", onClick: (at) => openModelMenu(at, { link: linkOf(sessionOf(where)), account: p.account, fallback: modelsFor(p.kind), current: p.model, onPick: (v) => { remoteSaveModel(p.origin, p.account, v); redraw(); } }) }),
      p.names.length > 1
        ? chip({ label: [p.account, " ", icon("chevron", 12)], dot: SERVER_DOT, title: "The login on " + p.name + " for this chat. It stays fixed for the whole chat.",
          onClick: (e) => menu(e.currentTarget, p.names.map((n) => ({ label: n, dot: SERVER_DOT, selected: n === p.account, value: n })), (it) => { remoteSave(m.baseUrl, { account: it.value }); redraw(); }) })
        : chip({ label: [p.account], dot: SERVER_DOT, title: "The login on " + p.name + " for this chat." }));
  }
  function remotePermMenu(anchor, m, p) {
    menu(anchor, [{ title: "Start new chats on " + p.name + " in" }, ...p.modes], (it) => { remoteSave(m.baseUrl, { permission: it.value }); redraw(); });
  }

  // The permission mode a new chat starts in: remembered on this device; Asks first unless changed. Only modes the server offers (bypass needs BYX_ALLOW_BYPASS=1).
  function startPerm() { return startMode(ls.get("byx.v2.newChatPerm", "default"), getState().termModes, kind()); }      // a remembered Auto is not carried to a Copilot, Codex or provider account
  function permMenu(anchor, st) {
    menu(anchor, [{ title: "Start new chats in" }, ...modeItems(startPerm(), st.termModes, kind()).filter((m) => m.value !== "plan")], (it) => { ls.set("byx.v2.newChatPerm", it.value); redraw(); });
  }
  function drawCtx(st) {
    clear(ctxRow);
    const need = folderNeeded(transportMode(), store());
    pickLine.textContent = need ? PICK_FIRST : ""; pickLine.hidden = !need;
    const away = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null;
    const proj = projectOf(project, st.projects), issue = st.projects.length ? folderIssue(project, st.projects) : "";     // a folder from an older visit that is not a project: said here, not at the first failed Start
    noteLine.textContent = unlinkedNote; noteLine.hidden = !unlinkedNote;
    const spaces = spacesOf(st), chips = contextChips({ mode: transportMode(), switching: st.switching, folderNeeded: need, folder: proj ? proj.name : project ? baseName(project) : "", spaces, space: spaceNow(st) });
    const [mc, fc, wc] = ["machine", "folder", "worktree"].map((k) => chips.find((c) => c.key === k)), sc = chips.find((c) => c.key === "space");
    const spaceChip = sc ? tag(sc.label, { title: "The Space this chat goes into once it has started", onClick: (e) => spaceMenu(e.currentTarget, spaces) }) : null;
    if (!away && heldNow()) { put(ctxRow, whereChip(st, mc), spaceChip); return; }      // the link's Server is not listed: only Where (the plain "not connected" state) and the Space, no folder of this computer
    if (away) {      // a Linked Server: its own folders and permission modes
      const p = remoteChoices({ machine: away, sess: sessionOf(where) });
      put(ctxRow, whereChip(st, mc), remoteFolderChip(away), spaceChip,
        p.state === "ready" ? tag("Permissions: " + modeLabel(p.permission), { title: "The permission mode a new chat on " + away.name + " starts in (Plan starts in plan mode).", onClick: (e) => remotePermMenu(e.currentTarget, away, p) }) : null);
      return;
    }
    put(ctxRow,
      whereChip(st, mc),
      tag(fc.label, { warn: fc.warn, title: project || "Your home folder", onClick: () => pickFolder() }),
      spaceChip,
      issue ? h("span", { class: "hero-msg err", role: "alert" }, issue) : null,
      tag(wc.label, { title: "Run in a separate git worktree. Not available from this screen yet." }),
      tag("Permissions: " + modeLabel(startPerm()), { title: "The permission mode a new chat starts in (Plan starts in plan mode). The mode chip in the chat changes it later.", onClick: (e) => permMenu(e.currentTarget, st) }));
  }
  function spaceMenu(anchor, spaces) {
    menu(anchor, [{ title: "Space" }, { label: "No space", value: "", selected: !spaceNow(getState()) }, ...spaces.map((x) => ({ label: x.name, value: x.id, selected: x.id === spaceNow(getState()) }))], (it) => { spaceId = it.value; redraw(); });
  }
  // Where the chat runs: "On the Server" on a Server's console; on Desktop This computer, a menu of This computer and the Linked Servers when Server switching is on.
  function whereChip(st, mc) {
    const m = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null;
    if (!m && !heldNow()) where = LOCAL_ID;      // a Server that went away: back to This computer (not the Server a link named: that one stays, see settleLink)
    const held = !m && heldNow();
    if (!mc.menu && !held) return tag(mc.label, { title: "Where the chat runs." });
    return tag(h("span", { class: "tag-l" }, m ? m.name : held ? "That Server" : mc.label), { title: "Where the chat runs.",      // tag-l: a long Server name is cut with … inside its tag, never wider than the row
      onClick: (e) => menu(e.currentTarget, [{ title: "Where the chat runs" }, ...whereOptions(getState().machines).map((o) => (o.ok ? { label: o.name, value: o.id, hint: o.hint, selected: o.id === where } : { note: o.name + " · " + o.hint }))],
        (it) => { if (it.value !== where) { remoteProject = ""; linkOn = ""; unlinkedNote = ""; } where = it.value; flash("", ""); redraw(); }) });
  }
  // The folder on a Linked Server: its home folder or one of the projects it lists (names only; the Server turns a name into its own path)
  function remoteFolderChip(m) {
    if (remoteProject && !m.projects.includes(remoteProject)) remoteProject = "";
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
    hide() { away = true; },
    update(st) {
      if (away) { away = false; routeKey = null; firstRun.reopen(); }      // shown again: read the link again, even when it is the same one (a Space or folder picked on the chip last visit is not kept)
      const key = "new:" + (st.route.project || "") + ":" + (st.route.fresh || "") + ":" + (st.route.on || "") + ":" + (st.route.tab || "") + ":" + (st.route.space || "");
      if (key !== routeKey) {
        routeKey = key; spaceId = st.route.space || "";
        const far = !!st.route.on;      // on=<Server>: the link's project is a project NAME on that Server (its own folders), never a folder on this computer
        linkOn = st.route.on && (st.switching || switchingAvailable(transportMode())) ? st.route.on : ""; unlinkedNote = "";
        if (far) { if (st.route.fresh && !desktop) { project = ""; ls.set("byx.v2.project", ""); } }
        else if (st.route.project) { project = st.route.project; ls.set("byx.v2.project", project); noteFolderPicked(store()); } else if (st.route.fresh && !desktop) { project = ""; ls.set("byx.v2.project", ""); }
        where = linkOn || LOCAL_ID; openOn = st.route.tab === "term" ? "?tab=term" : ""; remoteProject = where !== LOCAL_ID && st.route.project ? st.route.project : ""; composer.focus();
        if (spaceNow(st) && !st.route.project && where === LOCAL_ID) pickFolder();      // from a Space: no folder came with the link, so the folder list opens at once (a Linked Server has its own Folder chip)
      }      // New session starts in the default folder (Byx Desktop: in the last folder used, spec 9)
      settleLink(st);
      if (st.conn !== "open" && tracker.abort()) ended("Lost the connection before the server answered. Check the sidebar before trying again: the chat may have been started.");
      const target = targetOf(st), rows = pickUpRows(st, target);
      const rn = remoteNow(st).c;      // a Linked Server's list arriving (or its accounts changing) redraws the chips
      const rsig = rn ? rn.state + ":" + (rn.state === "ready" ? rn.names.join(",") + ":" + rn.modes.map((x) => x.value).join(",") + ":" + rn.account + "/" + rn.model + "/" + rn.permission : "") : "";
      const sig = [modelLabel(), key, project, account, mode, modelId(), rsig, startableAccounts().length, st.projects.length, folderNeeded(transportMode(), store()), where, unlinkedNote, spaceNow(st), spacesOf(st).map((x) => x.id + ":" + x.name).join(","), remoteProject, st.switching ? (st.machines || []).map((m) => m.id + ":" + m.name + ":" + m.status + ":" + m.projects.length).join(",") : "",
        firstRunNow(st), st.termsLoaded !== false, chatsOf(st).length > 0, target ? target.id + ":" + target.label : "", rows.map((r) => r.id + ":" + r.status + ":" + r.title + ":" + r.sub).join(",")].join("|");
      if (firstRun && sig !== lastSig) firstRun.redraw();      // the accounts row follows the account table; the cards turn into the short list once there is a chat
      if (sig === lastSig) return;               // nothing this screen shows changed: don't rebuild (keeps open menus anchored)
      lastSig = sig; drawTitle(st); drawChips(); drawCtx(st); drawOpen(target); drawPickUp(rows);
    },
    focus: () => composer.focus(),
    nav,
  };
}
