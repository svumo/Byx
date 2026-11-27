// New chat: one big composer ("What should <project> work on?"), with Plan|Agent, model and account on the
// composer, and folder / machine / worktree underneath. A new chat is always a Claude Code terminal: Start sends
// `v2_term_create` (account, folder, model, mode and the first message in one go) and opens the terminal chat it answers with.
// Plan mode starts the terminal in plan mode. The model choices and the message shape live in lib/newChatModels.js.
import { h, clear, put } from "../lib/dom.js";
import { projColor } from "../lib/projColor.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, menu, topbar } from "../components.js";
import { createComposer } from "./composer.js";
import { openFolderPicker } from "./folderPicker.js";
import { lockup, byxText } from "../lib/brand.js";
import { accountList, accountColor, accountOrDefault, baseName, projectOf } from "../lib/group.js";
import { modelKind } from "../lib/accounts.js";
import { LOCAL_ID, whereOptions, machineOf, reachable } from "../lib/machines.js";
import { modelsFor, modelStorageKey, termModel, modelLabel as labelOf, newChatMessage, folderIssue, createStartTracker } from "../lib/newChatModels.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

export function createNewChat({ ws, bus, getState, nav, noteFor }) {
  // The account is one of the person's own Claude config folders (accounts.js); the choice is theirs and stays fixed for the whole chat.
  let mode = "agent", pref = ls.get("byx.v2.accountPref", ""), project = ls.get("byx.v2.project", "");
  const pick = () => accountOrDefault(pref);
  let account = pick();
  let routeKey = null, lastSig = "";
  let where = LOCAL_ID;      // the "where" chip (Server switching on): This computer, or a Linked Server (lib/machines.js). Back to This computer each time New session opens
  const kind = () => modelKind(account);      // the model list follows the account's tool: Claude aliases, Copilot's models, Codex's own default
  const modelKey = () => modelStorageKey(kind());
  const modelId = () => termModel(kind(), ls.get(modelKey(), ""));
  const modelLabel = () => labelOf(kind(), modelId());

  const title = h("h1", { class: "hero-title" });
  const composer = createComposer({
    hero: true, placeholder: "Describe a task",
    onFlash: (k, t) => flash(k, t),
    onSend: (p) => start(p),
  });
  const ctxRow = h("div", { class: "hero-ctx" });
  const msg = h("div", { class: "hero-msg", role: "status" });
  const el = h("section", { class: "newchat", "aria-label": "New chat" }, topbar("New chat"), h("div", { class: "nc-body" }, h("div", { class: "hero" }, lockup(48), title, composer.el, ctxRow, msg)));

  function flash(kind, text) { msg.className = "hero-msg " + kind; msg.textContent = text; }

  // One start at a time (lib/newChatModels.js createStartTracker): the create carries a request id of its own and only the answer with that id opens a chat.
  // While it waits the Send button is off and "Starting…" shows; a failure of any kind (an error answer, a lost socket, no answer in time) gives the button
  // back and leaves the typed text and images exactly where they were. Only a success clears the composer.
  const tracker = createStartTracker();
  let settling = false, giveUp = 0;
  function ended(failText) { clearTimeout(giveUp); settling = false; composer.setBusy(false); if (failText) flash("err", failText); }

  function start({ text, images }) {
    if (settling) { flash("", "Still starting your chat, one moment…"); return; }
    const st = getState(), issue = st.projects.length ? folderIssue(project, st.projects) : "";
    if (issue) { flash("err", issue); return; }
    if (where !== LOCAL_ID) {      // a chat on a Linked Server: the connection that would start it there is not built yet (M4), so nothing is sent
      const m = st.switching ? machineOf(st.machines, where) : null;
      flash("err", !m ? "That Server is no longer linked. Pick where the chat runs." : !reachable(m) ? m.name + " is not connected, so a chat can't start there." : "Starting a chat on " + m.name + " is not available yet. Pick This computer to start it here.");
      return;
    }
    let name = text.replace(/\s+/g, " ").trim();
    if (name.length > 40) name = name.slice(0, 40).replace(/\s\S*$/, "") + "…";
    account = pick();
    const b = tracker.begin({ text, images });
    if (b.busy) { flash("", "Still starting your chat, one moment…"); return; }
    let out; try { out = newChatMessage({ text, images, name, account, kind: kind(), project, model: modelId(), plan: mode === "plan", rid: b.rid }); } catch (e) { tracker.abort(); flash("err", e.message); return; }
    composer.setBusy(true); flash("", "Starting…");
    giveUp = setTimeout(() => { if (tracker.expire()) ended("The server did not answer. Check the sidebar before trying again: the chat may have been started."); }, 20500);
    if (!ws.send(out)) { tracker.abort(); ended("Not connected to the server. Try again in a moment."); }
  }
  // The server answers a create with v2_term_created (the app has already added the terminal to its list by now).
  bus.on("v2_term_created", (m) => {
    const w = tracker.claim(m); if (!w) return;                         // not the answer to a start this screen is waiting for
    const id = m.terminal && m.terminal.id; if (!id) { ended("The server did not say which terminal it started"); return; }
    settling = true; clearTimeout(giveUp);
    const to = "#/sessions/" + encodeURIComponent(id);
    composer.clear(); ended(); flash("", "");
    if (location.hash.startsWith("#/new")) location.hash = to;      // the chat is already in the sidebar if you moved on meanwhile
  });
  bus.on("v2_term_error", (m) => { if (tracker.failure(m)) ended(m.error || "Could not start the chat"); });

  function drawChips() {
    const c = composer.chipsEl; clear(c);
    account = pick();
    const accounts = accountList();
    c.append(
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; } }),
      h("span", { class: "grow" }),
      chip({ label: [modelLabel(), " ", icon("chevron", 12)], onClick: (e) => menu(e.currentTarget, modelsFor(kind()).map((m) => ({ label: m[1], value: m[0], selected: m[0] === modelId() })), (it) => { ls.set(modelKey(), it.value); redraw(); }), title: "Model" }),
      accounts.length > 1
        ? chip({ label: [account, " ", icon("chevron", 12)], dot: accountColor(account), title: "The login for this chat (a Claude, GitHub Copilot or OpenAI Codex account). It stays fixed for the whole chat.",
          onClick: (e) => menu(e.currentTarget, accounts.map((a) => ({ label: a.id, dot: a.color, selected: account === a.id, value: a.id })), (it) => { pref = it.value; ls.set("byx.v2.accountPref", pref); account = pick(); redraw(); }) })
        : null);
  }

  function drawCtx(st) {
    clear(ctxRow);
    const proj = projectOf(project, st.projects), issue = st.projects.length ? folderIssue(project, st.projects) : "";     // a folder from an older visit that is not a project: said here, not at the first failed Start
    put(ctxRow,
      whereChip(st),
      chip({ label: [proj ? proj.name : project ? baseName(project) : "Default folder", " ", icon("chevron", 12)], dot: projColor(project || (proj && proj.name)), dotTitle: proj ? proj.name : null, title: project || "Your home folder", onClick: () => pickFolder() }),
      project ? h("span", { class: "mono ctx-path" }, project) : null,
      issue ? h("span", { class: "hero-msg err", role: "alert" }, issue) : null,
      chip({ label: ["Worktree off"], title: "Run in a separate git worktree. Not available from this screen yet.", disabled: true }));
  }
  // Where the chat runs. Without Server switching only This computer (the chip stays a plain label); with it, a menu of This computer and the Linked Servers.
  function whereChip(st) {
    const m = st.switching && where !== LOCAL_ID ? machineOf(st.machines, where) : null;
    if (!m) where = LOCAL_ID;      // a Server that went away: back to This computer
    if (!st.switching) return chip({ label: ["This computer"], title: "Where the chat runs.", disabled: true });
    return chip({ label: [icon(m ? "server" : "desktop", 13), m ? m.name : "This computer", " ", icon("chevron", 12)], title: "Where the chat runs.",
      onClick: (e) => menu(e.currentTarget, [{ title: "Where the chat runs" }, ...whereOptions(getState().machines).map((o) => (o.ok ? { label: o.name, value: o.id, hint: o.hint, selected: o.id === where } : { note: o.name + " · " + o.hint }))],
        (it) => { where = it.value; flash("", ""); redraw(); }) });
  }
  function pickFolder() {
    const st = getState();
    openFolderPicker({ projects: st.projects, projectsOnly: true, current: folderIssue(project, st.projects) ? "" : project, onPick: (p) => { project = p; ls.set("byx.v2.project", p); redraw(); composer.focus(); } });
  }
  function redraw() { lastSig = ""; const st = getState(); drawTitle(st); drawChips(); drawCtx(st); }
  function drawTitle(st) {
    const proj = projectOf(project, st.projects);
    title.replaceChildren(...byxText("What should " + (proj ? proj.name : project ? baseName(project) : "Byx") + " work on?"));      // every Byx in the font, including a project that has the name in it
  }

  return {
    el, composer,
    update(st) {
      const key = "new:" + (st.route.project || "") + ":" + (st.route.fresh || "");
      if (key !== routeKey) { routeKey = key; if (st.route.project) { project = st.route.project; ls.set("byx.v2.project", project); } else if (st.route.fresh) { project = ""; ls.set("byx.v2.project", ""); } where = LOCAL_ID; composer.focus(); }      // New session starts in the default folder
      if (st.conn !== "open" && tracker.abort()) ended("Lost the connection before the server answered. Check the sidebar before trying again: the chat may have been started.");
      const sig = [key, project, account, mode, modelId(), accountList().length, st.projects.length, where, st.switching ? (st.machines || []).map((m) => m.id + ":" + m.name + ":" + m.status).join(",") : ""].join("|");
      if (sig === lastSig) return;               // nothing this screen shows changed: don't rebuild (keeps open menus anchored)
      lastSig = sig; drawTitle(st); drawChips(); drawCtx(st);
    },
    focus: () => composer.focus(),
    nav,
  };
}
