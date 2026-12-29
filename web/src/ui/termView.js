// The chat for a Claude Code terminal (route #/sessions/t<N>). Two tabs over one process: Chat (the normalised transcript
// from the terminal bridge, with the composer) and Terminal (the raw screen). A permission or question dialog shows as an
// inline card with one button per numbered line on the screen; the header carries Stop (Esc). Talks to its Engine through an engine session (lib/engineSession.js: v2_term_*)
// and the transcript HTTP route. This file wires the parts together and keeps the transcript; the header, banners, chips, question card
// and queued follow-ups are drawn by termHead.js, termBanners.js, termChips.js, termNeeds.js and termFollowUps.js.
import { onLists } from "../lib/modelList.js";
import { h, clear } from "../lib/dom.js";
import { segmented, menuButton, openLayers } from "../components.js";
import { createOutbox, directChat } from "../lib/outbox.js";
import { createSendMessage, errText } from "../lib/sendMessage.js";
import { createComposer } from "./composer.js";
import { createTermLog, createRunTail } from "./termChat.js";
import { createRawTerm } from "./termRaw.js";
import { createTermHead, createCarryOn } from "./termHead.js";
import { createTermBanners } from "./termBanners.js";
import { createTermChips } from "./termChips.js";
import { createTermNeeds } from "./termNeeds.js";
import { createFollowUps } from "./termFollowUps.js";
import { toolOfKind } from "../lib/slashData.js";
import { agentMemory, agentQuery } from "../lib/agents.js";
import { createAgentRow, openAgentList } from "./agentRow.js";
import { createAgentView } from "./agentView.js";
import { dragHasFiles } from "../lib/fileAttach.js";
import { afterSent } from "../lib/sentText.js";
import { changeNote, modeRefusal } from "../lib/termControls.js";
import { localNet } from "../lib/net.js";
import { accountKind, toolWord } from "../lib/accounts.js";
import { createZoomStore, createZoomKeys, zoomWheel, apply as zoomApply } from "../lib/chatZoom.js";
import { isTermId, createNoteBox, upsertItems, buildTimeline, runningSince, runningStep, termAsSession, withoutStaleNeeds, pendingFirst, withPendingFirst } from "../lib/termData.js";

const zoomStore = createZoomStore();      // one for the page: every split window reads and writes the same stored levels (keyed by chat)
const zoomKeys = createZoomKeys();        // one for the page too: a single key listener picks the chat a zoom key acts on
// Esc on a plan card's feedback step: one keydown listener per document however many chat views there are (a split window has several); each view adds a handler
const planEsc = new Set(), planEscDocs = new WeakSet();
function addPlanEsc(doc, fn) {
  planEsc.add(fn); if (planEscDocs.has(doc)) return;
  planEscDocs.add(doc); doc.addEventListener("keydown", (e) => { for (const f of planEsc) f(e); });
  doc.addEventListener("keyup", (e) => { if (e.key === "Escape" && escDown) escUp = Date.now(); }, true);
  globalThis.window?.addEventListener?.("blur", () => { escDown = false; });
}
// The Esc that closed a sub-agent's view counts once, however long it is held: no view does anything more with Escape until the key is let go. KeyboardEvent.repeat
// alone is not enough (some Linux webviews and browsers leave it false), and some send a release right before each repeated press: a press that soon is the same hold.
const SAME_HOLD_MS = 50;
let escDown = false, escUp = 0;
function escHeld() {
  if (!escDown) return false;
  if (escUp && Date.now() - escUp > SAME_HOLD_MS) { escDown = false; return false; }
  escUp = 0; return true;
}

/**
 * onTogglePanel: the details-panel button in the header (the panel itself is drawn by app.js).
 * compact: a multiplexer window (ui/mux.js): the window bar above carries the title and the panel buttons, so the header is one slim row of status, Stop and usage.
 * onSplit(anchor, id): the "open another chat beside this one" button of the full-size header.
 * panelOpen(): whether the details panel shows now (the header's button then reads "Hide details").
 * session: the Engine this chat runs on (lib/engineSession.js): its terminals, accounts and modes, send and call, and its socket's messages.
 * A chat on a Linked Server (ui/remoteChat.js) is this same view with: that Server's session, net (lib/net.js: that Server, through the paired device's token and tickets), readOnly() ("" or why nothing can be changed from here: a device the Server made Read only), accounts() (that Server's accounts, for Carry on), lead
 * (a strip over the banners: where the chat runs) and attachSheet false (the Attach sheet's skills and memory are this computer's).
 * outbox(): the queued follow-ups of the engine this chat runs on (lib/outbox.js), shared by every view so they are sent while another chat is on screen; without one the view keeps its own.
 * chatKey(id): the name everything this view remembers about a chat is kept under: its draft, zoom, notices (a Linked Server's chat ids repeat this computer's and other Servers').
 */
export function createTermView({ session, getState, nav = (hash) => { location.hash = hash; }, onTogglePanel = () => {}, setStats = () => {}, compact = false, onSplit = null, panelOpen = () => false,
  net = localNet, readOnly = () => "", accounts = null, lead = null, attachSheet = true, chatKey = (id) => id, modelLink = () => ({ origin: "", send: (m) => session.send(m) }), outbox = null, setLearning = null }) {
  let wantTerm = false, curId = null, tab = "chat", opened = false, flashTimer = 0, moreBusy = false, wantLimit = 300;      // wantLimit: how far back the person has paged (kept across a reconnect)
  const narrow = window.matchMedia ? window.matchMedia("(max-width: 899px)") : { matches: false };    // narrow layout: one slim header row, one row of chips under the composer
  const phone = window.matchMedia ? window.matchMedia("(max-width: 599px)") : { matches: false };     // a phone (the phone chat tabs' width): the header row holds the Chat/Terminal switch as icons and a ... menu; 600-899 px keeps the strip under the row
  const who = (s) => toolWord(accountKind((s && s.account) || ""));      // "Claude", "Copilot" or "Codex": the tool this chat runs, for every sentence that names it
  // follow-ups typed while Claude works. A Linked Server's view moves between Servers, so the outbox is asked for each time and watched the first time it is seen.
  const own = outbox ? null : createOutbox({ session }), watched = new Set();
  const noticeSeen = () => tab === "chat" && el.isConnected && !el.closest("[hidden]");      // on its Terminal tab, or behind a split window's Files tab: the app's notice says it instead
  const box = () => {
    const b = outbox ? outbox() : own;
    if (!watched.has(b)) { watched.add(b); b.watch((id, e) => {
      if (id !== curId || b !== box()) return false;
      const seen = noticeSeen();
      if (seen && e.type === "failed") flash("err", "A queued message was not sent: " + e.why); else if (seen && e.type === "busy" && e.why) flash("err", e.why);
      draw(); return seen;
    }); }
    return b;
  };
  let doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" };
  const keyNow = () => (curId ? chatKey(curId) : "");
  const drafts = new Map();      // chat key -> { text, images }: what was written there and not sent, while another chat has the box
  let boxKey = "";               // the chat key whose draft is in the box, also while no chat is on screen
  let planFb = null;      // { at, n }: the person chose "Tell Claude what to change" on the plan card (needs.at, the line's number): the composer takes the feedback and Send answers with it
  let zoom = { chat: 1, term: 1 }, zoomPainted = 1, zoomStamp = 0;      // this chat's levels (lib/chatZoom.js): the Chat tab's transcript and composer, and the Terminal tab's font; zoomStamp: the chat's createdAt they were read for

  // Show all: one call in full, through this chat's own net, so a chat on a Linked Server asks that Server (one without the route answers 404: the shortened text stays)
  async function fullCall(call, agent) {
    const r = await net.request("/api/v2/term/" + encodeURIComponent(curId) + "/call?call=" + encodeURIComponent(call) + (agent ? "&agent=" + encodeURIComponent(agent) : ""), { cache: "no-store" });
    return r.ok ? r.json() : r.status === 404 ? { gone: true } : null;
  }
  const log = createTermLog({ media: net.mediaSrc, fullCall }), raw = createRawTerm({ net, readOnly, onZoom: (a) => doZoom(a, "term"), attach: async (id, images) => {      // a picture pasted on the Terminal tab: the server saves it, the tab types the path
    const r = await session.call({ type: "v2_term_attach_image", id, images }, 20000);
    if (!r || r.type !== "v2_term_ack" || !Array.isArray(r.paths)) throw new Error(errText(r));
    return r.paths;
  } });
  const composer = createComposer({ placeholder: "Message Claude", onFlash: (k, t) => flash(k, t), onSend: (x) => send(x), slashTool: () => { const s = summary(); return s ? toolOfKind(accountKind(s.account || "")) : ""; },
    net, attachTo: attachSheet ? () => { const s = termAsSession(summary()); return s ? { session: s } : null; } : null,      // "+ Attach" opens the Attach sheet for this chat (spec 6.3)
    uploadTo: () => (curId && isTermId(curId) ? curId : null) });      // files go to this chat's own folder on the engine (lib/fileAttach.js)
  const head = h("header", { class: "chat-head" }), banners = h("div", { class: "tbanners" });
  const more = h("div", { class: "tmore", hidden: true });
  const empty = h("div", { class: "term-note tempty", hidden: true });
  const uid = "tv" + Math.random().toString(36).slice(2, 8);         // the tab list points at its two panes (aria-controls)
  const chatPane = h("div", { class: "tpane", id: uid + "-chat", role: "tabpanel", "aria-label": "Chat" }, more, log.el, empty);
  const rawPane = h("div", { class: "tpane tpane--raw", id: uid + "-term", role: "tabpanel", "aria-label": "Terminal", hidden: true }, raw.el);
  // A sub-agent open in this window (ui/agentView.js): its conversation in place of the main one, which stays open behind it with its draft and scroll.
  let toInsert = "", agentId = "", agentSent = "", focused = true, kept = null, agents = [], agentsSig = "";
  const openAgent = (id) => nav("#/sessions/" + encodeURIComponent(curId) + agentQuery(id));
  const backToMain = () => nav("#/sessions/" + encodeURIComponent(curId));
  const listAgents = (anchor) => openAgentList(anchor, { net, id: curId, onOpen: openAgent });
  let agentView = null;
  const noFiles = (e) => { if (dragHasFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = "none"; } };      // read only: a file dropped here is not attached, and the browser does not open it either
  const viewOfAgent = () => { if (!agentView) { agentView = createAgentView({ media: net.mediaSrc, fullCall, onBack: backToMain }); body.insertBefore(agentView.el, rawPane); for (const x of [agentView.el, offBox]) for (const k of ["dragover", "drop"]) x.addEventListener(k, noFiles); } return agentView; };
  const agentRow = createAgentRow({ onBack: backToMain, list: listAgents });
  for (const k of ["dragover", "drop"]) agentRow.el.addEventListener(k, noFiles);
  const offBox = h("div", { class: "composer rchat-composer off agoff", "aria-disabled": "true", hidden: true }, h("span", { class: "rchat-ph" }, "You are reading a sub-agent. Go back to write to Claude."));
  const body = h("div", { class: "chat-body tbody" }, chatPane, rawPane);
  const flashEl = h("div", { class: "tflash", role: "status", hidden: true });
  const needsHost = h("div", { class: "tneeds-host" }), queueHost = h("div", { class: "tqueue-host" }), notesHost = h("div", { class: "tnotes-host", "aria-label": "Attachment changes" });
  const dock = h("div", { class: "dock" }, h("div", { class: "dock-in" }, needsHost, notesHost, flashEl, queueHost, agentRow.el, composer.el, offBox));
  // Chat | Terminal is a tab list (spec 5.6.5): arrows move and switch, Home/End jump. On a desktop and from 600 to 899 px it is the strip under the header (spec 6.3, 6.14); under 600 px it sits in the header row as icons.
  const tabs = segmented({ options: [{ value: "chat", label: "Chat", icon: "chat" }, { value: "term", label: "Terminal", icon: "term" }], value: "chat", tabs: true, label: "Chat or Terminal", controls: (v) => uid + "-" + v, onChange: (v) => setTab(v) });
  const tabsBar = h("div", { class: "ctabs", hidden: true });
  const el = h("section", { class: "chat tchat", tabindex: "-1", "aria-label": "Terminal chat" }, head, tabsBar, lead, banners, body, dock);      // banners under the Chat | Terminal strip, over the transcript (spec 6.3)
  composer.dropOn(chatPane);      // files dropped anywhere on the conversation are attached to the message (the box lights up)

  const runTail = createRunTail();
  const summary = () => withoutStaleNeeds((session.terms() || []).find((t) => t.id === curId) || null, doc.items);      // a permission card the transcript has gone past is dropped here too (lib/termData.js)
  // Rebuild a region only when what it shows changed: while Claude streams, items arrive every half second, and rebuilding a button
  // between a press and its release would eat the click.
  const sigs = {};
  const changed = (k, v) => { const s = JSON.stringify(v); if (sigs[k] === s) return false; sigs[k] = s; return true; };

  function flash(kind, text) {
    if (kind === "clear") { if (flashEl.textContent === text) flashEl.hidden = true; return; }
    flashEl.hidden = false; flashEl.className = "tflash" + (kind === "err" ? " err" : ""); flashEl.textContent = text;
    clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashEl.hidden = true; }, 7000);
  }
  // One-off messages for a terminal that is not on screen yet (the new-chat screen starts one, then opens it). They are shown once the
  // terminal's header is up (the dock is hidden before that), so each gets its full time on screen. Bounded, and dropped for terminals that are gone.
  const parked = createNoteBox();
  function flashFor(id, kind, text) { id = String(id); if (id === curId && summary()) { flash(kind, text); return; } parked.park(chatKey(id), { kind, text }); }
  function replayParked() {
    const list = parked.take(keyNow());
    if (tab === "chat" && !el.closest("[hidden]")) for (const n of box().refused.take(curId)) if (!n.since || n.since === createdAtOf()) list.push({ kind: "err", text: "A message was not sent: " + n.text });      // kept while nobody can see it here
    if (!list.length) return;
    flash(list.some((f) => f.kind === "err") ? "err" : "", list.map((f) => f.text).join(" "));
  }
  // Attachment changes ("Attached skill X"): the server keeps each one until the terminal's turn is over or the next message goes out, then tells Claude once.
  // The chip says which: "queued until Claude finishes" while it waits, "Claude told" after (and goes away after a while). One chip per batch (`at`).
  const attachNotes = new Map();                        // terminal id -> Map(at -> the attach_note)
  function drawNotes() {
    const mine = curId && attachNotes.get(curId) ? [...attachNotes.get(curId).values()] : [];
    if (!changed("notes", [curId, mine.map((n) => [n.at, n.text, !!n.pending])])) return;
    clear(notesHost);
    for (const n of mine) notesHost.append(h("div", { class: "achip" + (n.pending ? " pending" : ""), role: "status" }, h("span", { class: "dot", style: { background: n.pending ? "var(--warn)" : "var(--skill)" } }), String(n.text || "Attachments changed"), h("span", { class: "achip-s" }, n.pending ? "queued until " + who(summary()) + " finishes" : who(summary()) + " told")));
  }
  function attachNote(m) {
    const id = String(m.chat); if (!attachNotes.has(id)) attachNotes.set(id, new Map());
    const mapOf = attachNotes.get(id), key = String(m.at || m.text);
    if (m.cancelled) mapOf.delete(key); else { mapOf.set(key, m); if (!m.pending) setTimeout(() => { if (mapOf.get(key) === m) { mapOf.delete(key); drawNotes(); } }, 20000); }
    if (id === curId) drawNotes();
  }
  let lastErr = "";                                     // the reason the last failed call() gave (the card shows it, the toast goes away)

  async function call(msg, okText, ms) {
    const r = await session.call(msg, ms);
    const why = () => (msg && msg.type === "v2_term_mode" ? modeRefusal(errText(r), msg.mode, !!accounts) : errText(r));      // a Server that does not offer the mode says "mode must be one of ...": plain words instead
    if (r && r.type === "v2_term_error") { lastErr = why(); flash("err", lastErr); return null; }
    if (!r || r.ok === false || r.type !== "v2_term_ack") { lastErr = why(); flash("err", lastErr); return null; }
    if (okText) flash("", okText);
    return r;
  }

  const planFbOn = (s) => !!(planFb && s && s.needs && s.needs.kind === "plan" && s.needs.at === planFb.at);
  // What happens to a message (sent, queued, refused ...) is decided in lib/sendMessage.js; here the outcome is applied. It may come once another chat is on screen: it is applied to the chat the message was sent from.
  const sendMessage = createSendMessage({ session, outbox: box });
  function send(message) {
    const s = summary(); if (!s || agentId) return;
    const key = keyNow(), from = box();
    const chat = { id: curId, status: s.status, who: who(s), tool: toolOfKind(accountKind(s.account || "")), readOnly: readOnly(), feedback: planFbOn(s) ? planFb.n : null, direct: directChat(s) };
    return sendMessage(message, chat, (o) => {
      const here = key === keyNow();
      if (o.kind === "answered" && here) planFb = null;
      if (o.gone) { if (o.box === undefined) dropDraft(key, o.gone.text); else composer.setText(o.box); dropSent(key, o.gone.images, o.gone.files); }
      if (!o.ok && !(here && noticeSeen())) from.unsent(o.id, o.why, s.createdAt || 0);      // the app says it now, and the chat in the view that shows it next
      if (!here) return;
      if (o.redraw === "queue") followUps.draw(); else if (o.redraw === "chat") draw();
      if (o.why) flash(o.ok ? "" : "err", o.why);
    });
  }

  composer.el.addEventListener("input", () => { if (curId) sendMessage.edited(curId, composer.getText()); });
  /** Stop means stop: queued follow-ups wait for "Send now" (or Clear). The header's button and Esc. */
  function stop() {
    const b = box(); if (b.queue.size(curId)) b.queue.pause(curId);
    sendMessage.stopped(curId); b.changed(curId);
    return call({ type: "v2_term_interrupt", id: curId });
  }
  // What this view keeps about a chat goes when the chat is closed for good: its id may be another chat's next. That is when its Engine is connected and lists its chats without this one,
  // or lists another chat under the id (createdAt). A chat that is only offline, or not listed yet, keeps everything; so does the one on screen until it is left.
  const known = new Map();      // chat key -> its createdAt (0: not known yet), for each chat that was opened here
  function forgetClosed() {
    if (!session.listed()) return;
    const of = chatKey(""), born = new Map((session.terms() || []).map((t) => [chatKey(t.id), t.createdAt || 0]));
    for (const [key, was] of [...known]) {
      if (!key.startsWith(of)) continue;
      const now = born.get(key), gone = now === undefined && session.open() && key !== keyNow();
      if (!gone && !(was && now && was !== now)) { if (!was && now) known.set(key, now); continue; }
      known.delete(key); drafts.delete(key); chips.forget(key);
      const id = key.slice(of.length); sendMessage.forget(id); if (!of) attachNotes.delete(id);
      if (key === boxKey) { composer.setText(""); composer.setPictures([]); composer.dropFiles(); if (key === keyNow()) known.set(key, now || 0); else boxKey = ""; }
    }
  }

  // The header, the banners, the chips under the composer, the question card and the queued follow-ups are their own modules (termHead.js,
  // termBanners.js, termChips.js, termNeeds.js, termFollowUps.js), each given this view's state and actions.
  // Zoom: Ctrl + - 0 and Ctrl+wheel with the pointer or focus in this chat zoom the tab that shows (the Chat tab: transcript and composer; the Terminal tab: the font).
  // The keys come from the page's one listener (zoomKeys above; the focus beats the pointer), the wheel from this element. Both capture and stop the event, so xterm never
  // scrolls or sends it; with neither on a chat the browser keeps its page zoom. Each window of a split has its own view, so it zooms on its own.
  // The question card and the queued follow-ups are not zoomed: their height caps are in viewport units and must stay what they say.
  const zoomTab = () => (tab === "term" ? "term" : "chat");
  function paintZoom() {
    if (zoomPainted === zoom.chat) return;
    const l = log.el, atEnd = l.scrollHeight - l.scrollTop - l.clientHeight < 8;      // a transcript at the bottom stays at the bottom
    zoomPainted = zoom.chat;
    l.style.zoom = composer.el.style.zoom = zoom.chat === 1 ? "" : String(zoom.chat);
    if (atEnd) log.scrollEnd();
  }
  const createdAtOf = () => { const t = (session.terms() || []).find((x) => x.id === curId); return (t && t.createdAt) || 0; };
  function loadZoom(stamp) { zoomStamp = stamp; zoom = zoomStore.get(keyNow(), stamp); paintZoom(); raw.setScale(zoom.term); }
  function doZoom(action, which = zoomTab()) {
    const next = zoomApply(zoom[which], action);
    if (next === zoom[which]) return;      // at 50% or 200%, or already 100%: nothing changes
    zoom = { ...zoom, [which]: next };
    if (curId) zoomStore.set(keyNow(), { [which]: next }, zoomStamp);
    if (which === "chat") paintZoom(); else raw.setScale(next);
    const inHead = head.contains(document.activeElement);
    draw();      // the header's N% chip
    const again = inHead ? head.querySelector(".chd-zoom, .chd-more") : null;      // the header was rebuilt under the focus: it goes to the new Zoom button (a phone: the ... menu that holds zoom)
    if (again) again.focus();
  }
  const onScreen = () => { if (!curId || !document.body.contains(el)) return false; for (let n = el; n && n !== document.body; n = n.parentNode) if (n.hidden) return false; return true; };
  zoomKeys.add(el, { ready: onScreen, zoom: (a) => doZoom(a) });
  let wheelAt = 0;
  el.addEventListener("wheel", (e) => {
    const a = zoomWheel(e); if (!a || !curId) return;
    e.preventDefault(); e.stopPropagation();
    const now = Date.now(); if (now - wheelAt < 60) return;      // a smooth wheel or a pinch sends many events: about one step each 60 ms
    wheelAt = now; doZoom(a);
  }, { capture: true, passive: false });

  onLists(() => { if (curId) draw(); });
  // A note that went with a denial leaves the composer (or the stored draft, when another chat is on screen by now); anything written since stays.
  function dropDraft(key, text) {
    if (key === boxKey) return composer.dropText(text);
    const d = drafts.get(key), rest = d ? afterSent(d.text, text) : null; if (rest !== null) d.text = rest;
  }
  function dropSent(key, images, files) {
    if (key === boxKey) return composer.dropSent(images, files);
    const d = drafts.get(key), gone = new Set((images || []).map((p) => p.data)); if (d) d.images = d.images.filter((p) => !gone.has(p.data));
  }
  // Learning (the header's switch): one setting for every chat of the login, kept in the app's state (lib/syncedSettings.js)
  const learning = () => !!(getState() || {}).learning;
  function toggleLearning() {
    const inHead = head.contains(document.activeElement);
    setLearning(!learning());
    if (curId) draw();
    const again = inHead ? head.querySelector(".chd-learn, .chd-more") : null;
    if (again) again.focus();
  }
  // Each part is given what it uses of this view's state and actions, and no more. queue is asked for each time (a Linked Server's view moves between Servers).
  const chatId = () => curId, redraw = () => draw(), rawStatus = () => ((session.terms() || []).find((t) => t.id === curId) || {}).status || "";
  const carry = createCarryOn({ id: chatId, session, accounts, nav, flash });              // "Carry on in a new chat": the header's account chip (desktop) or the composer's (phone, split window)
  const header = createTermHead({ id: chatId, key: keyNow, who, summary, doc: () => doc, changed, narrow, phone, call, stop, carry, zoomTab, zoomLevel: () => zoom[zoomTab()], doZoom, agentOpen: () => !!agentId && tab === "chat", learning, toggleLearning: setLearning ? toggleLearning : null },
    { head, tabs, tabsBar, onTogglePanel, onSplit, compact, panelOpen });
  const bannerView = createTermBanners({ id: chatId, key: keyNow, who, tab: () => tab, setTab, getState, session, nav, changed, call, flash }, { banners });
  const chips = createTermChips({ id: chatId, key: keyNow, who, session, accounts, modelLink, narrow, compact, changed, call, flash, carry }, { composer });      // modelLink: where this chat's model lists are asked; null on a Linked Server below level 12
  const needs = createTermNeeds({ id: chatId, key: keyNow, who, summary, doc: () => doc, readOnly, call, lastErr: () => lastErr, flash, setTab, redraw, dropDraft, drawQueue: () => followUps.draw(), get queue() { return box().queue; },
    planFb: () => planFb, setPlanFb: (x) => { planFb = x; draw(); if (x) composer.focus(); } }, { needsHost, composer });
  const followUps = createFollowUps({ id: chatId, who, summary, rawStatus, changed, flash, redraw, outbox: box, agentOpen: () => !!agentId, get queue() { return box().queue; } }, { queueHost });
  for (const mq of compact ? [narrow] : [narrow, phone]) if (mq.addEventListener) mq.addEventListener("change", () => { if (curId) draw(); });

  function setTab(v) {
    tab = v; tabs.setValue(v); chatPane.hidden = v !== "chat"; rawPane.hidden = v !== "term"; dock.hidden = v !== "chat";
    if (v === "term") raw.show(curId); else raw.hide();
    draw();
    if (v === "chat") composer.refit();      // the keyboard may have come or gone while the box was hidden
  }

  // ---- transcript
  function drawLog(s) {
    const shown = withPendingFirst(buildTimeline(doc.items), doc.loaded ? pendingFirst.get(keyNow()) : null, { status: s.status, answered: needs.answered(s) });      // the first message of a new chat shows at once, "sending…", until Claude has it
    if (shown.settled) pendingFirst.clear(keyNow());
    // what waits in Claude Code's own queue, at the end, as the person's own message with no buttons
    const entries = [...shown.entries, ...((doc.queue && doc.queue.waiting) || []).map((w) => ({ kind: "user", key: "queue:" + w.key, text: w.text, images: w.images, ...(w.files ? { fileCount: w.files } : {}), waiting: true }))];
    const live = s.status === "running";
    if (live) runTail.set({ since: runningSince(doc.items), step: runningStep(doc.items) });
    loadAgents(s);
    log.sync(entries, live ? runTail.el : null, { live: live || s.status === "needs_you", learning: learning(), agents, onAgent: openAgent, onAgents: listAgents });      // waiting on a permission is still running: a call with no result has not been lost
    const none = !entries.length;
    empty.hidden = !none;
    if (none) {
      clear(empty);
      empty.append(...(!doc.loaded ? [h("b", null, doc.error || (session.open() ? "Loading the transcript…" : "Waiting for the connection…"))]
        : [h("b", null, "No messages in this terminal yet."), h("p", null, s.status === "stopped" ? "It has no session file to read. Resume it, or open the Terminal tab." : "Send the first message below, or watch it in the Terminal tab. The transcript appears once " + who(s) + " has written its session file.")]));
    }
    more.hidden = !(doc.truncatedBefore > 0);
    if (!more.hidden && changed("more", [doc.truncatedBefore, moreBusy])) { clear(more); more.append(h("button", { class: "btn btn--ghost", type: "button", disabled: moreBusy, onClick: loadMore }, moreBusy ? "Loading…" : doc.truncatedBefore > 500 ? "Show 500 earlier items (" + doc.truncatedBefore + " more before that)" : "Show " + doc.truncatedBefore + " earlier item" + (doc.truncatedBefore > 1 ? "s" : ""))); }
  }
  // Which step started which agent, also for the finished ones: read again only when what runs changed
  async function loadAgents(s) {
    if (!Array.isArray(s.work) || !doc.loaded) return;
    const key = keyNow(), sig = key + "|" + s.work.map((w) => [w.id, !!w.canOpen, w.step || ""].join(":")).join(",");      // an agent can be named before its file is there to open
    if (sig === agentsSig) return;
    agentsSig = sig;
    const r = await net.getJson("/api/v2/term/" + encodeURIComponent(curId) + "/agents");
    if (key !== keyNow() || sig !== agentsSig) return;      // another chat, or an older answer than the one asked for last
    if (!r || !r.ok) { setTimeout(() => { if (agentsSig === sig) { agentsSig = ""; if (curId && el.isConnected) draw(); } }, 5000); return; }      // a dropped link, or a locked device: asked again a little later
    agents = r.agents.filter((a) => a.kind === "agent" && a.canOpen); draw();
  }
  function subscribe() {
    if (!agentId || agentSent === agentId || !session.open() || !curId) return;
    agentSent = agentId; session.send({ type: "v2_term_agent_open", id: curId, agent: agentId, limit: 2000 });
  }
  function unsubscribe() { if (agentSent && curId && session.open()) session.send({ type: "v2_term_agent_close", id: curId, agent: agentSent }); agentSent = ""; }
  function showAgent(next) {
    if (next === agentId) return;
    const was = agentId, l = log.el;
    if (next && tab !== "chat") setTab("chat");      // first, so the main chat's place is read while it is in sight
    if (next && !was) kept = { top: l.scrollTop, end: l.scrollHeight - l.scrollTop - l.clientHeight < 8 };
    unsubscribe(); agentId = next;
    if (next) {
      viewOfAgent().start(next); subscribe();
    }
    draw();
    if (!next && was) {
      if (kept) { if (kept.end) log.scrollEnd(); else l.scrollTop = kept.top; }
      kept = null;
      if (toInsert) { composer.insertText(toInsert); toInsert = ""; composer.focus(); }      // now that the box is shown and can be measured
      else if (focused && !agentRow.focus()) composer.focus();
    } else if (next && focused) viewOfAgent().back.focus();
  }
  function drawAgent(s) {
    const open = !!agentId, chat = tab === "chat";
    chatPane.hidden = !chat || open; if (agentView) agentView.el.hidden = !chat || !open;
    composer.el.hidden = open; offBox.hidden = !open; needsHost.hidden = open; notesHost.hidden = open;      // the queue's box: termFollowUps.js
    agentRow.draw(s.work, agentId, agentView && agentView.info);
    if (open && agentView) agentView.update({ runs: (s.work || []).some((w) => w.id === agentId), needs: s.status === "needs_you", learning: learning() });
  }

  async function loadMore() {
    moreBusy = true; draw();
    const id = curId, key = keyNow(), n = Math.min(20000, doc.items.length + Math.min(500, doc.truncatedBefore)); wantLimit = Math.max(wantLimit, n);      // 500 more each time
    const r = await net.getJson("/api/v2/term/" + encodeURIComponent(id) + "/transcript?limit=" + n);
    moreBusy = false;
    if (key !== keyNow()) return;
    if (r && r.ok) doc = { ...doc, items: r.items, truncatedBefore: r.truncatedBefore || 0, stats: r.stats || doc.stats };
    else flash("err", "Could not load earlier messages.");
    draw();
  }

  function draw() {
    const s = summary(), listed = session.listed();
    if (!s) {
      for (const k of Object.keys(sigs)) delete sigs[k];
      clear(head); head.classList.remove("chd"); tabsBar.hidden = true; head.append(menuButton(), h("b", { class: "chat-title" }, listed ? "That terminal is gone" : "Loading…"));
      clear(banners); banners.hidden = true; needs.reset(); log.reset(); more.hidden = true; dock.hidden = true; chatPane.hidden = false; rawPane.hidden = true;
      empty.hidden = false; clear(empty); if (agentView) agentView.el.hidden = true; agentRow.reset();
      empty.append(h("b", null, listed ? "That terminal is not running." : "Looking for the terminal…"), h("p", null, listed ? "It may have been removed or the server restarted. Pick another chat from the sidebar." : ""),
        listed ? h("a", { class: "btn", href: "#/sessions" }, "Back to sessions") : null);
      return;
    }
    chatPane.hidden = tab !== "chat"; rawPane.hidden = tab !== "term"; dock.hidden = tab !== "chat";
    replayParked();
    header.draw(s); bannerView.draw(s); chips.draw(s); needs.draw(s); drawLog(s); drawAgent(s);
    const direct = directChat(s);
    composer.setRunning(s.status === "running" && !direct);        // a message sent now is queued (follow-up) and goes in when the turn is over; a direct chat just says "Send"
    if (planFb && !planFbOn(s.status === "needs_you" ? s : null)) planFb = null;      // answered in the Terminal tab, or Claude moved on: back to the buttons
    composer.setPlaceholder(readOnly() ? (narrow.matches ? "Read only on this device" : readOnly()) : s.status === "needs_you" && planFb ? (narrow.matches ? "What should change?" : "Tell " + who(s) + " what to change") : s.status === "needs_you" ? (narrow.matches ? "Answer above first" : "Answer the question above first") : s.status === "stopped" ? (narrow.matches ? "Resume to message" : "Resume the terminal to message it") : s.status === "running" && direct ? (narrow.matches ? "Message " + who(s) : who(s) + " is working. Your message goes into its queue") : s.status === "running" ? (narrow.matches ? "Queue a follow-up" : compact ? "Follow up (sent when done)" : who(s) + " is working. Type a follow-up: it is sent when " + who(s) + " finishes") : "Message " + who(s));
    box().pump(); followUps.draw(); drawNotes(); claimReturned();
  }

  // Messages Claude never took (Stop, or the terminal ended) come back into the box as a draft: claim, put in, then confirm. Only a view that shows the chat on its Chat tab claims.
  const putIn = new Set();      // chat key + entry key: already in the box, only the confirm is owed
  let claiming = false, claimSig = "", claimTimer = 0;
  async function claimReturned() {
    const n = (doc.queue && doc.queue.returned) || 0;
    if (!n) { claimSig = ""; return; }
    if (claiming || readOnly() || !noticeSeen() || !session.open()) return;
    const id = curId, key = keyNow(), room = composer.room(), sig = JSON.stringify([key, n, room]);
    if (sig === claimSig) return;
    claiming = true; claimSig = sig;
    clearTimeout(claimTimer); claimTimer = setTimeout(() => { claimSig = ""; claimReturned(); }, 31000);      // one claimed elsewhere and never confirmed is offered again
    try {
      const r = await session.call({ type: "v2_term_returned", id, room });
      const got = r && r.type === "v2_term_ack" && Array.isArray(r.returned) ? r.returned : [];
      if (!got.length || key !== keyNow()) return;      // (not confirmed: offered again)
      const fresh = got.filter((x) => !putIn.has(key + " " + x.key));
      if (fresh.length) {
        composer.putBack({ text: fresh.map((x) => x.text).filter(Boolean).join("\n\n"), images: fresh.flatMap((x) => x.images || []), files: fresh.flatMap((x) => x.files || []) });
        for (const x of fresh) putIn.add(key + " " + x.key);
        const notes = [...new Set(fresh.map((x) => x.note).filter(Boolean))];      // a note may say Byx cannot tell: then "Nothing was sent" is not claimed
        flash("", ["Your waiting messages are back in the message box.", ...(notes.length ? notes : ["Nothing was sent."])].join(" "));
      }
      await session.call({ type: "v2_term_returned", id, done: got.map((x) => x.key) });
    } finally { claiming = false; }
  }

  // ---- server events
  const mine = (m) => m && m.id === curId;
  const heard = {
    v2_term_snapshot: (m) => { if (!mine(m)) return; doc = { items: m.items || [], truncatedBefore: m.truncatedBefore || 0, stats: m.stats || null, queue: m.queue || null, loaded: true, error: "" }; claimSig = ""; setStats(curId, doc.stats); draw(); log.scrollEnd(); },
    v2_term_items: (m) => { if (!mine(m)) return; doc = { ...doc, items: upsertItems(doc.items, m.upserts), stats: m.stats || doc.stats, queue: m.queue || doc.queue }; if (m.stats) setStats(curId, doc.stats); draw(); },      // fresh totals ride with every update: the Context tab reads them
    v2_term_status: (m) => { if (mine(m)) draw(); },
    v2_term_state: (m) => { if (mine(m)) draw(); },
    v2_term_agent_snapshot: (m) => { if (mine(m) && m.agent === agentId) { viewOfAgent().message(m); draw(); } },
    v2_term_agent_items: (m) => { if (mine(m) && m.agent === agentId) { viewOfAgent().message(m); draw(); } },
    v2_term_created: (m) => { carry.created(m); },
    v2_term_mode_note: (m) => { if (mine(m) && m.notAvailable) flash("", changeNote({ op: "mode", mode: m.mode, notAvailable: true, wanted: m.wanted }, m.wanted)); },      // Auto that did not take (a change queued while it worked, a chat started in Auto, Auto dropped late): no ack carries it
    v2_term_error: (m) => { if (carry.failed(m)) return; if (mine(m) && m.op === "agent_open") { if (agentId) viewOfAgent().gone(); return; } if (mine(m) && m.op === "open") { doc = { ...doc, loaded: true, error: m.code === "no_such_terminal" ? "That terminal no longer exists." : m.error || "Could not open the terminal" }; draw(); } },
  };
  session.on((m) => { if (m && Object.hasOwn(heard, m.type)) heard[m.type](m); });

  // Esc stops a running turn (the hint on Stop), on the Chat tab of the full-size chat only: the Terminal tab sends Esc to Claude Code itself, and an open
  // menu, sheet, popover, slide-over or drawer takes Esc first (those either stop the key or are checked here).
  if (!compact) document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || escHeld() || e.defaultPrevented || e.repeat || agentId || !curId || tab !== "chat" || !el.isConnected || openLayers()) return;
    if (el.closest("[hidden]") || document.querySelector(".app--sheet, .app--drawer")) return;
    const s = summary(); if (!s || s.status !== "running") return;
    e.preventDefault(); stop();
  });
  // In a sub-agent's view Esc only goes back (in a split: the window with the focus), and never stops Claude (the same one listener as below)
  addPlanEsc(document, (e) => {
    if (e.key !== "Escape" || escHeld() || e.defaultPrevented || e.repeat || !agentId || !focused || tab !== "chat" || !el.isConnected || openLayers() || el.closest("[hidden]") || document.querySelector(".app--sheet, .app--drawer")) return;
    e.preventDefault(); escDown = true; escUp = 0; backToMain();
  });
  // Esc on the plan card's feedback step goes back to the three buttons (the page's one listener, addPlanEsc above).
  addPlanEsc(document, (e) => {
    if (e.key !== "Escape" || escHeld() || e.defaultPrevented || agentId || !planFb || !curId || tab !== "chat" || !el.isConnected || openLayers() || el.closest("[hidden]")) return;
    e.preventDefault(); planFb = null; draw();
  });

  function close() { unsubscribe(); if (curId && opened) session.send({ type: "v2_term_close", id: curId }); opened = false; raw.hide(); }

  return {
    el, composer,
    update(st) {
      const id = st.route.id;
      forgetClosed();
      if (id !== curId) {
        if (curId) close();
        composer.stopVoice();      // words spoken for one chat can't go to another
        for (const k of Object.keys(sigs)) delete sigs[k];
        flashEl.hidden = true;
        toInsert = ""; agentId = ""; agentSent = ""; agents = []; agentsSig = ""; kept = null; if (agentView) agentView.el.hidden = true; agentRow.reset(); composer.el.hidden = false; offBox.hidden = true;
        planFb = null; curId = id; wantLimit = 300; doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" }; log.reset(); needs.reset(); header.reset();      // the previous chat's question card must not stay on the next chat
        if (boxKey !== keyNow()) {      // what is in the box is the draft of the chat before, also when that one was closed first
          if (boxKey) drafts.set(boxKey, { text: composer.getText(), images: composer.pictures() });
          composer.dropFiles();      // a file uploaded for one chat can't go to another
          boxKey = keyNow(); const d = drafts.get(boxKey) || { text: "", images: [] }; drafts.delete(boxKey);
          composer.setText(d.text); composer.setPictures(d.images);
        } else composer.refit();
        if (id && !known.has(keyNow())) known.set(keyNow(), createdAtOf());
        tab = "chat"; tabs.setValue("chat"); opened = false;
        wantTerm = (st.route && st.route.tab) === "term";
        loadZoom(createdAtOf());      // a chat opens at the levels it was left at (100% when new)
      } else if (createdAtOf() && createdAtOf() !== zoomStamp) loadZoom(createdAtOf());      // the list came after the chat, or the id is a new chat now
      const open = session.open();
      if (session.listed()) { const live = (session.terms() || []).map((t) => chatKey(t.id)); box().refused.prune((session.terms() || []).map((t) => t.id)); parked.prune(live, chatKey("")); pendingFirst.prune(live, chatKey("")); }
      if (!open) { opened = false; agentSent = ""; }
      if (curId && isTermId(curId) && open && !opened) { opened = true; session.send({ type: "v2_term_open", id: curId, limit: wantLimit }); }
      if (wantTerm && opened) { wantTerm = false; setTab("term"); return; }      // opened by link on the Terminal tab (sign-in chat): once, after the chat is open
      // the address says which sub-agent; a split window without the focus keeps its own
      focused = !st.route.unfocused;
      const agent = curId && isTermId(curId) ? (focused ? st.route.agent || "" : agentMemory.get(keyNow())) : "";
      if (focused && curId) agentMemory.set(keyNow(), agent);
      draw();
      showAgent(agent); subscribe();
    },
    hide() { composer.stopVoice(); if (curId) { close(); curId = null; agentId = ""; } },
    focus: () => composer.focus(),
    toChat() { if (tab !== "chat") setTab("chat"); },
    /** Files' "use in chat": into the main chat's box, which is brought back when a sub-agent is open over it. */
    insert(text) { if (agentId) { toInsert += text; backToMain(); } else composer.insertText(text); },
    flashFor, attachNote,
  };
}
