// New chat (spec 6.2, concept #new / #firstrun): the page header, the hero (the 46 px lockup and "What should <project> work on?"), the full composer with
// Agent | Plan, model and account on it, and the chip row under it: where it runs, the folder, worktree, permissions (lib/newChatModels.js contextChips).
// Below: "Pick up where you left off" (running / needs you / ready, at most 5: pickUpChats) and the CLIs (ui/firstRun.js): on Byx Desktop the three cards
// while this computer has no chats yet, then a short list; on a Server's console always the short list, "CLIs on this Server". A new chat is always a Claude Code terminal: Start sends
// `v2_term_create` (account, folder, model, mode and the first message in one go) and opens the terminal chat it answers with.
// Plan mode starts the terminal in plan mode. The model choices and the message shape live in lib/newChatModels.js.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, menu, topbar, tag, sec, card, pill } from "../components.js";
import { createComposer } from "./composer.js";
import { openFolderPicker } from "./folderPicker.js";
import { lockup, byxText } from "../lib/brand.js";
import { startableAccounts, accountColor, accountOrDefault, baseName, projectOf } from "../lib/group.js";
import { modelKind } from "../lib/accounts.js";
import { LOCAL_ID, whereOptions, machineOf, startRefusal } from "../lib/machines.js";
import { modelsFor, modelStorageKey, termModel, modelLabel as labelOf, newChatMessage, folderIssue, createStartTracker, pickUpChats, contextChips, PICK_FIRST } from "../lib/newChatModels.js";
import { transportMode } from "../lib/transport.js";
import { postJson } from "../lib/socket.js";
import { firstRunOn, folderNeeded, noteFolderPicked, isFirstRun } from "../lib/firstRun.js";
import { createFirstRun } from "./firstRun.js";
import { termRows, pendingFirst } from "../lib/termData.js";
import { checkSlash, toolOfKind } from "../lib/slashData.js";
import { modeItems, modeLabel } from "../lib/termControls.js";      // the Permissions chip: the same choices as a chat's mode chip

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const store = () => { try { return globalThis.localStorage || null; } catch { return null; } };
// The chats as rows (the app's state holds the terminals; a test may hand rows in directly)
const chatsOf = (st) => (st && Array.isArray(st.sessions) ? st.sessions : termRows((st && st.v2terms) || []));
// The full first run only once the terminal list has arrived and is empty (no flash of the cards while it loads)
const firstRunNow = (st) => !!st && st.termsLoaded !== false && isFirstRun(transportMode(), chatsOf(st));

// remoteStart(machine id, ask) -> Promise<{ ok, id } | { ok: false, error }>: a chat on a Linked Server (app.js, lib/machines.js createMachines startChat).
// onProjects(list): the project list after "Add as a project" in the folder sheet made a repo outside the project folders a project (app.js puts it in the store).
// sessionOf(machine id) -> that Linked Server's session (lib/linkedServers.js session(id): listed(), accounts(), modes()) or null: its own account, model and permission mode choices.
export function createNewChat({ ws, bus, getState, nav, noteFor, remoteStart = null, sessionOf = () => null, onProjects = () => {} }) {
  // The account is one of the person's own Claude config folders (accounts.js); the choice is theirs and stays fixed for the whole chat.
  let mode = "agent", pref = ls.get("byx.v2.accountPref", ""), project = ls.get("byx.v2.project", "");
  const pick = () => accountOrDefault(pref);
  let account = pick();
  let routeKey = null, lastSig = "";
  let openOn = "";      // "?tab=term": the new chat opens on its Terminal tab (Fleet's New terminal here)
  let where = LOCAL_ID;      // the "where" chip (Server switching on): This computer, or a Linked Server (lib/machines.js). Back to This computer each time New session opens
  let remoteProject = "";    // with a Linked Server picked: one of its projects by name ("" = its home folder). Its folders are its own, never this computer's
  const kind = () => modelKind(account);      // the model list follows the account's tool: Claude aliases, Copilot's models, Codex's own default
  const modelKey = () => modelStorageKey(kind());
  const modelId = () => termModel(kind(), ls.get(modelKey(), ""));
  const modelLabel = () => labelOf(kind(), modelId());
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
  const msg = h("div", { class: "hero-msg", role: "status" });
  const pickUp = h("section", { class: "recent nc-pickup", "aria-label": "Pick up where you left off" });
  // Byx Desktop only (lib/firstRun.js): the CLI cards and accounts under the composer, and the first chat needs a folder picked on purpose.
  // A Server's console keeps its default folder and shows only the short list of the Server's own CLIs.
  const desktop = firstRunOn(transportMode());
  const firstRun = createFirstRun({ nav, onProjects, where: desktop ? "this computer" : "this Server", compact: () => !desktop || !firstRunNow(getState()) });
  const ncBody = h("div", { class: "nc-body" });
  composer.dropOn(ncBody);      // files dropped anywhere on the page are attached to the first message
  const el = h("section", { class: "newchat", "aria-label": "New chat" }, topbar({ title: "New chat" }), put(ncBody,
    h("div", { class: "hero" }, lockup(46), title, h("div", { class: "nc-comp" }, composer.el, ctxRow, pickLine, msg)), pickUp, firstRun.el));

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
    let out; try { out = newChatMessage({ text, images, files, name, account, kind: kind(), project, model: modelId(), plan: mode === "plan", permission: startPerm(), rid: b.rid }); } catch (e) { tracker.abort(); flash("err", e.message); return; }
    composer.setBusy(true); flash("", "Starting…");
    giveUp = setTimeout(() => { if (tracker.expire()) ended("The server did not answer. Check the sidebar before trying again: the chat may have been started."); }, 20500);
    if (!ws.send(out)) { tracker.abort(); ended("Not connected to the server. Try again in a moment."); }
  }
  // A chat on a Linked Server: sent over that Server's own socket (lib/linkedServers.js), in its home folder or one of its projects, with the account, model and permission
  // mode picked from that Server's own lists (this computer's accounts are not that Server's; the picks are remembered per Server on this device). The same words as a start on one of its ssh hosts when it can't.
  function startRemote(st, { text, images, name }) {
    const m = st.switching ? machineOf(st.machines, where) : null, no = startRefusal(m, "", !!remoteStart);
    if (no || !m || !remoteStart) { flash("err", no || "That Server can't start chats."); return; }
    settling = true; composer.setBusy(true); flash("", "Starting on " + m.name + "…");
    const p = remotePicks(sessionOf(where));
    remoteStart(m.id, { text, images, name, project: remoteProject, plan: mode === "plan", ...(p ? { account: p.account, model: p.model, permission: p.permission } : {}) }).then((r) => {
      if (!r.ok) { ended(r.error); return; }
      composer.clear(); ended(); flash("", "");
      if (location.hash.startsWith("#/new")) location.hash = "#/sessions/" + encodeURIComponent(r.id) + openOn;
    }, () => ended("Could not start the chat on " + m.name + "."));
  }
  // The server answers a create with v2_term_created (the app has already added the terminal to its list by now).
  bus.on("v2_term_created", (m) => {
    const w = tracker.claim(m); if (!w) return;                         // not the answer to a start this screen is waiting for
    const id = m.terminal && m.terminal.id; if (!id) { ended("The server did not say which terminal it started"); return; }
    settling = true; clearTimeout(giveUp);
    pendingFirst.park(id, { text: w.text, images: (w.images || []).length, files: (w.files || []).length });      // the chat shows it at once as the person's bubble, "sending…", until the transcript has it
    const to = "#/sessions/" + encodeURIComponent(id) + openOn;
    composer.clear(); ended(); flash("", "");
    if (location.hash.startsWith("#/new")) location.hash = to;      // the chat is already in the sidebar if you moved on meanwhile
  });
  bus.on("v2_term_error", (m) => { if (tracker.failure(m)) ended(m.error || "Could not start the chat"); });

  function drawChips() {
    const c = composer.chipsEl; clear(c);
    account = pick();
    const accounts = startableAccounts();      // not a Copilot or Codex account whose CLI is not installed (Settings › Accounts says how to install it)
    if (where !== LOCAL_ID) { drawRemoteChips(c); return; }      // a Linked Server: its own accounts and models (this computer's are not that Server's)
    put(c,      // put, not append: append writes a null slot as the text "null"
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }),
      h("span", { class: "grow" }),
      chip({ label: [modelLabel(), " ", icon("chevron", 12)], onClick: (e) => menu(e.currentTarget, modelsFor(kind()).map((m) => ({ label: m[1], value: m[0], selected: m[0] === modelId() })), (it) => { ls.set(modelKey(), it.value); redraw(); }), title: "Model" }),
      accounts.length > 1
        ? chip({ label: [account, " ", icon("chevron", 12)], dot: accountColor(account), title: "The login for this chat (a Claude, GitHub Copilot or OpenAI Codex account). It stays fixed for the whole chat.",
          onClick: (e) => menu(e.currentTarget, accounts.map((a) => ({ label: a.id, dot: a.color, selected: account === a.id, value: a.id, hint: a.who || "" })), (it) => { pref = it.value; ls.set("byx.v2.accountPref", pref); account = pick(); redraw(); }) })
        : null);
  }

  // A Linked Server's choices (its v2_term_list: accounts and modes), held to what it lists now. Picks are remembered per Server on this device (byx.v2.newChatRemote.<id>).
  // null until its list has arrived, and when it listed no accounts (an older Server: the chat uses its default login and model).
  const remoteKey = (id) => "byx.v2.newChatRemote." + id;
  const remoteSaved = (id) => { try { const o = JSON.parse(ls.get(remoteKey(id), "")); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
  const remoteSave = (id, patch) => ls.set(remoteKey(id), JSON.stringify({ ...remoteSaved(id), ...patch }));
  const remoteNames = (sess) => (sess ? sess.accounts() : []).filter((a) => a && typeof a.name === "string" && a.name).map((a) => a.name);
  // The Permissions choices on a Server: the modes it offers for that account's tool, never plan (the Agent | Plan switch covers it)
  const remoteModes = (sess, acct, cur) => modeItems(cur, sess.modes(), modelKind(acct)).filter((m) => m.value !== "plan" && (m.value === "default" || sess.modes().includes(m.value)));
  function remotePicks(sess) {
    if (!sess || !sess.listed()) return null;
    const names = remoteNames(sess); if (!names.length) return null;
    const saved = remoteSaved(where), account = names.includes(saved.account) ? saved.account : names[0], k = modelKind(account);
    const model = termModel(k, saved.model), permission = remoteModes(sess, account, "").some((m) => m.value === saved.permission) ? saved.permission : "default";
    return { names, account, kind: k, model, permission };
  }
  // A Server's accounts get a neutral dot: this computer's colour for a same-named account would suggest the same login
  const SERVER_DOT = "var(--tx3)";
  // A one-line note in the chip row (disabled): the text is cut with an ellipsis, never wider than the row; the full words are the title
  const noteChip = (text, title) => chip({ label: [h("span", { class: "chip-t" }, text)], title, disabled: true });
  function drawRemoteChips(c) {
    const m = machineOf(getState().machines, where), name = m ? m.name : "the Server", sess = sessionOf(where), p = remotePicks(sess);
    const seg = segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }), grow = h("span", { class: "grow" });
    if (!sess || !sess.listed()) {      // not connected (its socket dropped) says so; Waiting is only for a Server that is connecting and has not sent its list yet
      if (!sess || sess.dropped()) { put(c, seg, grow, noteChip(name + " is not connected", name + " is not connected. Its accounts show once it is back; the chat cannot start on it until then.")); return; }
      put(c, seg, grow, noteChip("Waiting for " + name + "…", name + " has not sent its accounts yet."));
      return;
    }
    if (!p) { put(c, seg, grow, noteChip(name + ": default login and model", name + " did not list its accounts: the chat uses its default login and model. An older Server does not say which accounts it has.")); return; }
    put(c, seg, grow,
      chip({ label: [labelOf(p.kind, p.model), " ", icon("chevron", 12)], title: "Model", onClick: (e) => menu(e.currentTarget, modelsFor(p.kind).map((x) => ({ label: x[1], value: x[0], selected: x[0] === p.model })), (it) => { remoteSave(where, { model: it.value }); redraw(); }) }),
      p.names.length > 1
        ? chip({ label: [p.account, " ", icon("chevron", 12)], dot: SERVER_DOT, title: "The login on " + name + " for this chat. It stays fixed for the whole chat.",
          onClick: (e) => menu(e.currentTarget, p.names.map((n) => ({ label: n, dot: SERVER_DOT, selected: n === p.account, value: n })), (it) => { remoteSave(where, { account: it.value }); redraw(); }) })
        : chip({ label: [p.account], dot: SERVER_DOT, title: "The login on " + name + " for this chat." }));
  }
  function remotePermMenu(anchor, sess, p) {
    menu(anchor, [{ title: "Start new chats on " + sess.name + " in" }, ...remoteModes(sess, p.account, p.permission)], (it) => { remoteSave(where, { permission: it.value }); redraw(); });
  }

  // The permission mode a new chat starts in: remembered on this device; Asks first unless changed. Only modes the server offers (bypass needs BYX_ALLOW_BYPASS=1).
  function startPerm() { const offered = getState().termModes || []; const p = ls.get("byx.v2.newChatPerm", "default"); return !offered.length || offered.includes(p) ? p : "default"; }
  function permMenu(anchor, st) {
    menu(anchor, [{ title: "Start new chats in" }, ...modeItems(startPerm(), st.termModes, kind()).filter((m) => m.value !== "plan")], (it) => { ls.set("byx.v2.newChatPerm", it.value); redraw(); });
  }
  function drawCtx(st) {
    clear(ctxRow);
    const need = folderNeeded(transportMode(), store());
    pickLine.textContent = need ? PICK_FIRST : ""; pickLine.hidden = !need;
    const away = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null;
    const proj = projectOf(project, st.projects), issue = st.projects.length ? folderIssue(project, st.projects) : "";     // a folder from an older visit that is not a project: said here, not at the first failed Start
    const [mc, fc, wc] = contextChips({ mode: transportMode(), switching: st.switching, folderNeeded: need, folder: proj ? proj.name : project ? baseName(project) : "" });
    if (away) {      // a Linked Server: its own folders and permission modes
      const sess = sessionOf(where), p = remotePicks(sess);
      put(ctxRow, whereChip(st, mc), remoteFolderChip(away),
        p ? tag("Permissions: " + modeLabel(p.permission), { title: "The permission mode a new chat on " + away.name + " starts in (Plan starts in plan mode).", onClick: (e) => remotePermMenu(e.currentTarget, sess, p) }) : null);
      return;
    }
    put(ctxRow,
      whereChip(st, mc),
      tag(fc.label, { warn: fc.warn, title: project || "Your home folder", onClick: () => pickFolder() }),
      issue ? h("span", { class: "hero-msg err", role: "alert" }, issue) : null,
      tag(wc.label, { title: "Run in a separate git worktree. Not available from this screen yet." }),
      tag("Permissions: " + modeLabel(startPerm()), { title: "The permission mode a new chat starts in (Plan starts in plan mode). The mode chip in the chat changes it later.", onClick: (e) => permMenu(e.currentTarget, st) }));
  }
  // Where the chat runs: "On the Server" on a Server's console; on Desktop This computer, a menu of This computer and the Linked Servers when Server switching is on.
  function whereChip(st, mc) {
    const m = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null;
    if (!m) where = LOCAL_ID;      // a Server that went away: back to This computer
    if (!mc.menu) return tag(mc.label, { title: "Where the chat runs." });
    return tag(h("span", { class: "tag-l" }, m ? m.name : mc.label), { title: "Where the chat runs.",      // tag-l: a long Server name is cut with … inside its tag, never wider than the row
      onClick: (e) => menu(e.currentTarget, [{ title: "Where the chat runs" }, ...whereOptions(getState().machines).map((o) => (o.ok ? { label: o.name, value: o.id, hint: o.hint, selected: o.id === where } : { note: o.name + " · " + o.hint }))],
        (it) => { if (it.value !== where) remoteProject = ""; where = it.value; flash("", ""); redraw(); }) });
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
  function redraw() { lastSig = ""; const st = getState(); drawTitle(st); drawChips(); drawCtx(st); drawPickUp(pickUpChats(chatsOf(st), { projects: st.projects })); }
  function drawTitle(st) {
    const proj = projectOf(project, st.projects);
    title.replaceChildren(...byxText("What should " + (proj ? proj.name : project ? baseName(project) : "Byx") + " work on?"));      // every Byx in the font, including a project that has the name in it
  }

  let away = false;      // left for another screen: the CLI list asks again when New chat is shown again
  return {
    el, composer,
    hide() { away = true; },
    update(st) {
      if (away) { away = false; firstRun.reopen(); }
      const key = "new:" + (st.route.project || "") + ":" + (st.route.fresh || "") + ":" + (st.route.on || "") + ":" + (st.route.tab || "");
      if (key !== routeKey) { routeKey = key; if (st.route.project) { project = st.route.project; ls.set("byx.v2.project", project); noteFolderPicked(store()); } else if (st.route.fresh && !desktop) { project = ""; ls.set("byx.v2.project", ""); } where = st.route.on && st.switching && machineOf(st.machines, st.route.on) ? st.route.on : LOCAL_ID; openOn = st.route.tab === "term" ? "?tab=term" : ""; remoteProject = ""; composer.focus(); }      // New session starts in the default folder (Byx Desktop: in the last folder used, spec 9)
      if (st.conn !== "open" && tracker.abort()) ended("Lost the connection before the server answered. Check the sidebar before trying again: the chat may have been started.");
      const rows = pickUpChats(chatsOf(st), { projects: st.projects });
      const rsess = where !== LOCAL_ID ? sessionOf(where) : null, rp = remotePicks(rsess);      // a Linked Server's list arriving (or its accounts changing) redraws the chips
      const rsig = rsess ? (rsess.listed() ? "1" : rsess.dropped() ? "x" : "0") + ":" + remoteNames(rsess).join(",") + ":" + rsess.modes().join(",") + ":" + (rp ? rp.account + "/" + rp.model + "/" + rp.permission : "") : "";
      const sig = [key, project, account, mode, modelId(), rsig, startableAccounts().length, st.projects.length, folderNeeded(transportMode(), store()), where, remoteProject, st.switching ? (st.machines || []).map((m) => m.id + ":" + m.name + ":" + m.status + ":" + m.projects.length).join(",") : "",
        firstRunNow(st), rows.map((r) => r.id + ":" + r.status + ":" + r.title + ":" + r.sub).join(",")].join("|");
      if (firstRun && sig !== lastSig) firstRun.redraw();      // the accounts row follows the account table; the cards turn into the short list once there is a chat
      if (sig === lastSig) return;               // nothing this screen shows changed: don't rebuild (keeps open menus anchored)
      lastSig = sig; drawTitle(st); drawChips(); drawCtx(st); drawPickUp(rows);
    },
    focus: () => composer.focus(),
    nav,
  };
}
