// Starting a chat, once for both forms that do it: the New chat page (ui/newChat.js) and the quick start form of the split view's "+" (ui/quickNew.js). A form keeps its
// layout, its words around the pickers and what it does with a started chat; what can be picked for a place, what is sent and how the wait ends live here.
//   createStartChat({ ws, bus, getState, rules, account, remoteStart, sessionOf, setLayout, changed })   ->   { picks, start, busy, lost, stop }
// A place is where the chat runs: LOCAL_ID (this computer) or a Linked Server's machine id.
//   picks(where)        what the pickers show for that place now, and pick() to change one (below). null: that Server is not listed
//   start(where, ask, on)   start it there with those picks. ask: { text, images, files, project, plan, space }. on: what happens, each at most once except where said:
//                         busy(text)      nothing was started: another start is still waiting (the quick start form says nothing)
//                         refused(text)   nothing was sent, and the form was not locked
//                         waiting(text)   it is on its way: lock the form
//                         started(id)     the chat's id here ("<machine>~<id>" on a Linked Server). Its Space is saved and its first message parked by now
//                         failed(text)    unlock the form; what was typed stays. "" when a Server gave no reason
//                         crashed(text)   a Linked Server's start threw. Without it nobody is told, and the form keeps waiting
//   busy()              a start still waits (rules.locks says which starts count)
//   lost()              the socket went: a start on this computer that waits ends now, with rules.lost. The quick start form does not call it: it waits for the give-up
//   stop()              the form is closed. A start that waits still ends: a chat that starts goes into its Space, but started() is not called (it is in the sidebar);
//                         failed() and crashed() still are, so the form can say so elsewhere (startNotice) and keep what was typed
// One start at a time: the create carries a request id of its own and only the answer with that id counts (createStartTracker). An answer after the give-up opens nothing:
// the chat is in the sidebar.
//
// picks(where) for this computer, and for a Linked Server whose accounts are listed:
//   { state: "ready", account, accounts: [{ value, label, dot?, hint? }], kind, model, label, permission, modes, ask(), modelMenu(), pick({ account | model | permission }) }
//   accounts    a Copilot or Codex account whose CLI is not installed is not in it; a Server's have no dot or hint. label: the model's name. modes: menu rows, never plan
//   ask()       asks that place for the account's model list (once per connection); changed() is called when a list comes. modelMenu(): the options of ui/modelMenu.js
// A Linked Server that is not ready: { state: "waiting" | "dropped" | "bare", name, note: { text, title }, pick() } (lib/remoteChoices.js): an account or mode picked just
// before it went is still remembered.
import { startableAccounts, accountOrDefault } from "./group.js";
import { modelKind, accountHint } from "./accounts.js";
import { LOCAL_ID, machineOf, startRefusal } from "./machines.js";
import { listFor, askList, onLists, loadChoice, saveChoice } from "./modelList.js";
import { modelsFor, modelStorageKey, termModel, modelLabel, newChatMessage, folderIssue, createStartTracker } from "./newChatModels.js";
import { modeItems, startMode } from "./termControls.js";
import { remoteChoices, remoteAsk, remoteNote, remoteSave, remoteSaveModel, linkOf } from "./remoteChoices.js";
import { moveChat, chatKey } from "./spaces.js";
import { pendingFirst } from "./termData.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const ACCOUNT_KEY = "byx.v2.accountPref", PERM_KEY = "byx.v2.newChatPerm";
const GIVE_UP_MS = 20500;      // just past the tracker's own 20 s

// Where the two forms differ, side by side. Every line is how that form behaves today; a line that is the same in both can go.
/** The New chat page. */
export const NEW_CHAT = {
  remembers: true,           // the account and the permission mode picked are kept on this device for the next chat
  holds: false,              // accounts, models, modes and projects are read as they are now
  locks: "server",           // a waiting start on a Linked Server refuses every other; one on this computer refuses another on this computer only
  checksServer: true,        // a Server that cannot start a chat is refused here (lib/machines.js startRefusal), before anything is sent
  blankName: "",             // the name asked of a Linked Server when there is no message
  noAnswer: "The server did not answer. Check the sidebar before trying again: the chat may have been started.",
  noId: "The server did not say which terminal it started",
  lost: "Lost the connection before the server answered. Check the sidebar before trying again: the chat may have been started.",
};
/** The quick start form. */
export const QUICK_START = {
  remembers: false,          // the account starts as the window's, the permission mode as Asks first; both last as long as the form (a picked model is saved, as on the page)
  holds: true,               // the accounts, modes and projects are the ones there were when the form opened, the tool the one the account had when it was picked
  locks: "all",              // a waiting start refuses every other
  checksServer: false,       // remoteStart itself refuses, after the form said "Starting on…"
  blankName: "New chat",
  noAnswer: "The server did not answer. Check the sidebar: the chat may have been started.",
  noId: "The server did not say which chat it started",
  lost: "",
};

/** A chat's name from its first message: one line, cut at a word. */
export function chatName(text) {
  const name = String(text || "").replace(/\s+/g, " ").trim();
  return name.length > 40 ? name.slice(0, 40).replace(/\s\S*$/, "") + "…" : name;
}
/** The folder or Space picked for a chat is gone: a form says so and starts nothing until another is picked, never somewhere else instead. */
export const FOLDER_GONE = "That folder is gone. Pick another.", SPACE_GONE = "That Space is gone. Pick another, or No space.";
/** The notice (ui/machineToasts.js) for a start that failed after its form was closed or left. kept: where what was typed is now, "" when nothing was. */
export const startNotice = (reason, kept) => ({ key: "new-chat:" + reason, from: "New chat", title: "A chat did not start", text: (/[.!?…]$/.test(reason) ? reason : reason + ".") + (kept ? " " + kept : "") });
/** What picks() says in one string: it changes when a picker would look different ("" for null). */
export const picksSig = (p) => (p ? p.state + ":" + (p.state === "ready" ? p.accounts.map((a) => a.value).join(",") + ":" + p.modes.map((x) => x.value).join(",") + ":" + p.account + "/" + p.model + "/" + p.permission : "") : "");

/**
 * account: the quick start form's first choice (the window's). remoteStart(machine id, ask) -> Promise<{ ok, id } | { ok: false, error }> (app.js), or null.
 * sessionOf(machine id) -> that Server's session (lib/linkedServers.js) or null. setLayout(patch): saves a sidebar setting, here the chat's Space. changed(): a model list came.
 */
export function createStartChat({ ws, bus, getState, rules, account: first = "", remoteStart = null, sessionOf = () => null, setLayout = null, changed = () => {} }) {
  const localLink = { origin: "", send: (m) => ws.send(m) };

  // ---- this computer's picks
  let pref = rules.remembers ? ls.get(ACCOUNT_KEY, "") : first || ls.get(ACCOUNT_KEY, "");
  let account = accountOrDefault(pref), perm = "default", picked = "";      // picked: the model picked in this form (also saved): it stays when the account's list comes or is refreshed
  const held = rules.holds ? { st: getState(), accounts: startableAccounts(), kind: modelKind(account), model: "" } : null;
  const kindNow = () => (held ? held.kind : modelKind(account));
  const modesNow = () => (held ? held.st : getState()).termModes;
  const savedModel = () => termModel(modelKind(account), picked || loadChoice(ls, account, modelStorageKey(kindNow())), listFor("", account));
  if (held) held.model = savedModel();
  const modelNow = () => (held ? held.model : savedModel());
  // a remembered mode the account cannot have (Auto for a provider, Edits allowed for a Copilot or Codex account) is not carried to it
  const permNow = () => { if (!rules.remembers) return perm; const saved = ls.get(PERM_KEY, "default"); return modeRows(saved, modesNow(), kindNow()).some((m) => m.value === saved) ? saved : "default"; };
  const modeRows = (cur, modes, kind) => modeItems(cur, modes, kind).filter((m) => m.value !== "plan" && startMode(m.value, modes, kind) === m.value);      // never plan: the Agent | Plan switch covers it. Nor a mode a start would turn into Asks first
  const settle = () => { if (rules.remembers) account = accountOrDefault(pref); };      // the account table can have changed: what the pickers show is what a start uses

  function localPicks(st) {
    settle();
    const kind = kindNow(), model = modelNow(), permission = permNow();
    return {
      state: "ready", account, kind, model, permission, label: modelLabel(kind, model, listFor("", account)),
      accounts: (held ? held.accounts : startableAccounts()).map((a) => ({ value: a.id, label: a.id, dot: a.color || null, hint: accountHint(a) })),
      modes: modeRows(permission, held ? held.st.termModes : st.termModes, kind),
      ask: () => askList(localLink, account),
      modelMenu: () => ({ link: localLink, account, fallback: modelsFor(kind), current: model }),
      pick(p) {
        if (p.model !== undefined) { saveChoice(ls, account, p.model); if (held) held.model = picked = p.model; }
        if (p.permission !== undefined) { if (rules.remembers) ls.set(PERM_KEY, p.permission); else perm = p.permission; }
        if (p.account !== undefined) {      // another account can be another tool (Copilot, Codex, a provider): its own models and modes
          if (rules.remembers) { pref = p.account; ls.set(ACCOUNT_KEY, pref); settle(); return; }
          account = p.account; picked = ""; held.kind = modelKind(account); held.model = savedModel();
          if (!modeRows(perm, held.st.termModes, held.kind).some((m) => m.value === perm)) perm = "default";
        }
      },
    };
  }

  // ---- a Linked Server's picks: its own accounts, models and modes, remembered per Server on this device (lib/remoteChoices.js), the same for both forms
  const serverOf = (where, st) => (st.switching ? machineOf(st.machines, where) : null);
  function serverPicks(m) {
    const c = remoteChoices({ machine: m, sess: sessionOf(m.id) });
    const pick = (p) => {
      if (p.model !== undefined) remoteSaveModel(c.origin, c.account, p.model);
      if (p.permission !== undefined) remoteSave(c.origin, { permission: p.permission });
      if (p.account !== undefined) remoteSave(c.origin, { account: p.account });
    };
    if (c.state !== "ready") return { ...c, note: remoteNote(c), pick };
    const link = () => linkOf(sessionOf(m.id));      // asked for each time: what the Server allows this device can change
    return {
      ...c, label: modelLabel(c.kind, c.model, listFor(c.origin, c.account)), accounts: c.names.map((n) => ({ value: n, label: n })),
      ask: () => askList(link(), c.account),
      modelMenu: () => ({ link: link(), account: c.account, fallback: modelsFor(c.kind), current: c.model }), pick,
    };
  }

  /** st: the state a form has drawn (the modes offered are that state's; the pick is always the one now). */
  function picks(where, st = getState()) {
    if (where === LOCAL_ID) return localPicks(st);
    const m = serverOf(where, st); return m ? serverPicks(m) : null;
  }

  // ---- the start
  const tracker = createStartTracker();
  let onServer = false, giveUp = 0, gone = false;      // onServer: a start on a Linked Server waits. gone: the form is closed (stop)
  const busy = () => onServer || (rules.locks === "all" && !!tracker.pending());
  const end = () => { clearTimeout(giveUp); onServer = false; if (gone) deafen(); };
  const fail = (on, text) => { end(); on.failed(text); };
  const sayBusy = (on) => { if (on.busy) on.busy("Still starting your chat, one moment…"); };
  /** Put the chat that has just started (its Space key: its id here, "<Server>/<id>" on a Linked Server) in the Space chosen when it was sent. */
  function placeInSpace(key, space) {
    if (!space || !setLayout) return;
    const saved = (getState().sidebar || {}).spaces || [], next = moveChat(saved, key, space);
    if (next !== saved) setLayout({ spaces: next });      // unchanged: the Space was deleted meanwhile
  }

  function start(where, ask, on) {
    if (busy()) { sayBusy(on); return; }
    if (where === LOCAL_ID) startHere(ask, on); else startOnServer(where, ask, on);
  }
  function startHere({ text = "", images = [], files = [], project = "", plan = false, space = "" }, on) {
    const projects = (held ? held.st : getState()).projects || [], issue = projects.length ? folderIssue(project, projects) : "";
    if (issue) { on.refused(issue); return; }
    settle();
    const b = tracker.begin({ text, images, files, space, on });
    if (b.busy) { sayBusy(on); return; }
    const kind = kindNow(), model = modelNow();
    let out; try { out = newChatMessage({ text, images, files, name: chatName(text), account, kind, list: listFor("", account), project, model, plan, permission: startMode(permNow(), modesNow(), kind), rid: b.rid }); } catch (e) { tracker.abort(); on.refused(e.message); return; }
    on.waiting("Starting…");
    giveUp = setTimeout(() => { const w = tracker.expire(); if (w) fail(w.on, rules.noAnswer); }, GIVE_UP_MS);
    if (!ws.send(out)) { tracker.abort(); fail(on, "Not connected to the server. Try again in a moment."); }
  }
  // Over that Server's own socket (lib/linkedServers.js), in its home folder or one of its projects by name. An older Server that lists no accounts uses its default login and model.
  function startOnServer(where, { text = "", images, project = "", plan = false, space = "" }, on) {
    const m = serverOf(where, getState());
    const no = rules.checksServer || !m || !remoteStart ? startRefusal(m, "", !!remoteStart) : "";
    if (no) { on.refused(no); return; }
    onServer = true; on.waiting("Starting on " + m.name + "…");
    remoteStart(m.id, { text, ...(images ? { images } : {}), name: chatName(text) || rules.blankName, project, plan, ...remoteAsk(remoteChoices({ machine: m, sess: sessionOf(m.id) })) }).then((r) => {
      if (!r || !r.ok) { fail(on, (r && r.error) || ""); return; }
      placeInSpace(chatKey({ id: r.id, loc: { id: m.id } }), space); end(); if (!gone) on.started(r.id);
    }, on.crashed ? () => { end(); on.crashed("Could not start the chat on " + m.name + "."); } : undefined);
  }

  const offs = [
    // The server answers a create with v2_term_created (the app has already added the terminal to its list by now).
    bus.on("v2_term_created", (m) => {
      const w = tracker.claim(m); if (!w) return;      // not the answer to the start that waits here
      const id = m.terminal && m.terminal.id; if (!id) { fail(w.on, rules.noId); return; }
      clearTimeout(giveUp);
      pendingFirst.park(id, { text: w.text, images: w.images.length, files: w.files.length });      // the chat shows it at once as the person's bubble, "sending…", until the transcript has it
      placeInSpace(id, w.space); end(); if (!gone) w.on.started(id);
    }),
    bus.on("v2_term_error", (m) => { const w = tracker.failure(m); if (w) fail(w.on, m.error || "Could not start the chat"); }),
  ];
  const offLists = onLists(() => { if (held) held.model = savedModel(); changed(); });      // an account's model list arrived or was refreshed
  const deafen = () => { for (const off of offs) off(); };
  return {
    picks, start, busy,
    lost() { const w = tracker.abort(); if (w) fail(w.on, rules.lost); },
    stop() { gone = true; offLists(); if (!onServer && !tracker.pending()) deafen(); },
  };
}
