// The chat for a Claude Code terminal (route #/sessions/t<N>). Two tabs over one process: Chat (the normalised transcript
// from the terminal bridge, with the composer) and Terminal (the raw screen). A permission or question dialog shows as an
// inline card with one button per numbered line on the screen; the header carries Stop (Esc). Talks to the server over the shared /ws (v2_term_*)
// and the transcript HTTP route. This file wires the parts together and keeps the transcript; the header, banners, chips, question card
// and queued follow-ups are drawn by termHead.js, termBanners.js, termChips.js, termNeeds.js and termFollowUps.js.
import { onLists } from "../lib/modelList.js";
import { h, clear } from "../lib/dom.js";
import { segmented, menuButton, openLayers } from "../components.js";
import { createOutbox } from "../lib/outbox.js";
import { newMid } from "../lib/termQueue.js";
import { createComposer } from "./composer.js";
import { createTermLog, createRunTail } from "./termChat.js";
import { createRawTerm } from "./termRaw.js";
import { createTermHead, createCarryOn } from "./termHead.js";
import { createTermBanners } from "./termBanners.js";
import { createTermChips } from "./termChips.js";
import { createTermNeeds } from "./termNeeds.js";
import { createFollowUps } from "./termFollowUps.js";
import { checkSlash, toolOfKind, isBtw } from "../lib/slashData.js";
import { afterSent } from "../lib/sentText.js";
import { changeNote, modeRefusal } from "../lib/termControls.js";
import { localNet } from "../lib/net.js";
import { accountKind, toolWord } from "../lib/accounts.js";
import { createZoomStore, createZoomKeys, zoomWheel, apply as zoomApply } from "../lib/chatZoom.js";
import { isTermId, answerMessage, createNoteBox, upsertItems, buildTimeline, runningSince, runningStep, termAsSession, withoutStaleNeeds, pendingFirst, withPendingFirst } from "../lib/termData.js";

const zoomStore = createZoomStore();      // one for the page: every split window reads and writes the same stored levels (keyed by chat)
const zoomKeys = createZoomKeys();        // one for the page too: a single key listener picks the chat a zoom key acts on
// Esc on a plan card's feedback step: one keydown listener per document however many chat views there are (a split window has several); each view adds a handler
const planEsc = new Set(), planEscDocs = new WeakSet();
function addPlanEsc(doc, fn) { planEsc.add(fn); if (!planEscDocs.has(doc)) { planEscDocs.add(doc); doc.addEventListener("keydown", (e) => { for (const f of planEsc) f(e); }); } }

/** The chat view's state and actions that its parts (termHead.js and the others) are given. Returned as it is: this only names the shape. */
export const viewContext = (/** @type {any} */ c) => c;

/**
 * onTogglePanel: the details-panel button in the header (the panel itself is drawn by app.js).
 * compact: a multiplexer window (ui/mux.js): the window bar above carries the title and the panel buttons, so the header is one slim row of status, Stop and usage.
 * onSplit(anchor, id): the "open another chat beside this one" button of the full-size header.
 * panelOpen(): whether the details panel shows now (the header's button then reads "Hide details").
 * A chat on a Linked Server (ui/remoteChat.js) is this same view with: net (lib/net.js: that Server, through the paired device's token and tickets), its own ws and bus (that
 * Server's socket), readOnly() ("" or why nothing can be changed from here: a device the Server made Read only), accounts() (that Server's accounts, for Carry on), lead
 * (a strip over the banners: where the chat runs) and attachSheet false (the Attach sheet's skills and memory are this computer's).
 * outbox(): the queued follow-ups of the engine this chat runs on (lib/outbox.js), shared by every view so they are sent while another chat is on screen; without one the view keeps its own.
 * zoomKey(id): the name this chat's zoom is kept under (a Linked Server's chat ids repeat this computer's).
 */
export function createTermView({ ws, bus, getState, nav = (hash) => { location.hash = hash; }, onTogglePanel = () => {}, setStats = () => {}, compact = false, onSplit = null, panelOpen = () => false,
  net = localNet, readOnly = () => "", accounts = null, lead = null, attachSheet = true, zoomKey = (id) => id, modelLink = () => ({ origin: "", send: (m) => ws.send(m) }), outbox = null }) {
  let wantTerm = false, curId = null, tab = "chat", opened = false, flashTimer = 0, moreBusy = false, wantLimit = 300;      // wantLimit: how far back the person has paged (kept across a reconnect)
  const narrow = window.matchMedia ? window.matchMedia("(max-width: 899px)") : { matches: false };    // narrow layout: one slim header row, one row of chips under the composer
  const phone = window.matchMedia ? window.matchMedia("(max-width: 599px)") : { matches: false };     // a phone (the phone chat tabs' width): the header row holds the Chat/Terminal switch as icons and a ... menu; 600-899 px keeps the strip under the row
  const who = (s) => toolWord(accountKind((s && s.account) || ""));      // "Claude", "Copilot" or "Codex": the tool this chat runs, for every sentence that names it
  // follow-ups typed while Claude works. A Linked Server's view moves between Servers, so the outbox is asked for each time and watched the first time it is seen.
  // onWay: outbox -> chat id -> the message (text, pictures, files) the server has not answered yet (it answers once the tool has taken it, a second or more later)
  const onWay = new WeakMap(), wayOf = (b) => { let m = onWay.get(b); if (!m) onWay.set(b, m = new Map()); return m; };
  const own = outbox ? null : createOutbox({ call: (m, ms) => ws.call(m, ms), terms: () => { const st = getState(); return st.termsLoaded ? st.v2terms || [] : null; } }), watched = new Set();
  const box = () => {
    const b = outbox ? outbox() : own;
    if (!watched.has(b)) { watched.add(b); b.hold((id) => wayOf(b).has(id)); b.watch((id, e) => {
      if (id !== curId || b !== box()) return false;
      const seen = tab === "chat" && el.isConnected && !el.closest("[hidden]");      // on its Terminal tab, or behind a split window's Files tab: the app's notice says it instead
      if (seen && e.type === "failed") flash("err", "A queued message was not sent: " + e.why); else if (seen && e.type === "busy" && e.why) flash("err", e.why);
      draw(getState()); return seen;
    }); }
    return b;
  };
  let doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" };
  const drafts = new Map();
  let planFb = null;      // { at, n }: the person chose "Tell Claude what to change" on the plan card (needs.at, the line's number): the composer takes the feedback and Send answers with it
  let zoom = { chat: 1, term: 1 }, zoomPainted = 1, zoomStamp = 0;      // this chat's levels (lib/chatZoom.js): the Chat tab's transcript and composer, and the Terminal tab's font; zoomStamp: the chat's createdAt they were read for

  const log = createTermLog({ media: net.mediaSrc }), raw = createRawTerm({ net, readOnly, onZoom: (a) => doZoom(a, "term"), attach: async (id, images) => {      // a picture pasted on the Terminal tab: the server saves it, the tab types the path
    const r = await ws.call({ type: "v2_term_attach_image", id, images }, 20000);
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
  const body = h("div", { class: "chat-body tbody" }, chatPane, rawPane);
  const flashEl = h("div", { class: "tflash", role: "status", hidden: true });
  const needsHost = h("div", { class: "tneeds-host" }), queueHost = h("div", { class: "tqueue-host" }), notesHost = h("div", { class: "tnotes-host", "aria-label": "Attachment changes" });
  const dock = h("div", { class: "dock" }, h("div", { class: "dock-in" }, needsHost, notesHost, flashEl, queueHost, composer.el));
  // Chat | Terminal is a tab list (spec 5.6.5): arrows move and switch, Home/End jump. On a desktop and from 600 to 899 px it is the strip under the header (spec 6.3, 6.14); under 600 px it sits in the header row as icons.
  const tabs = segmented({ options: [{ value: "chat", label: "Chat", icon: "chat" }, { value: "term", label: "Terminal", icon: "term" }], value: "chat", tabs: true, label: "Chat or Terminal", controls: (v) => uid + "-" + v, onChange: (v) => setTab(v) });
  const tabsBar = h("div", { class: "ctabs", hidden: true });
  const el = h("section", { class: "chat tchat", tabindex: "-1", "aria-label": "Terminal chat" }, head, tabsBar, lead, banners, body, dock);      // banners under the Chat | Terminal strip, over the transcript (spec 6.3)
  composer.dropOn(chatPane);      // files dropped anywhere on the conversation are attached to the message (the box lights up)

  const runTail = createRunTail();
  const summary = () => withoutStaleNeeds((getState().v2terms || []).find((t) => t.id === curId) || null, doc.items);      // a permission card the transcript has gone past is dropped here too (lib/termData.js)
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
  function flashFor(id, kind, text) { id = String(id); if (id === curId && summary()) { flash(kind, text); return; } parked.park(id, { kind, text }); }
  function replayParked() {
    const list = parked.take(curId); if (!list.length) return;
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
  const errText = (r) => (r && (r.error || (r.type === "v2_term_error" ? "the request failed" : ""))) || "the server did not answer";
  let lastErr = "";                                     // the reason the last failed call() gave (the card shows it, the toast goes away)

  async function call(msg, okText, ms) {
    const r = await ws.call(msg, ms);
    const why = () => (msg && msg.type === "v2_term_mode" ? modeRefusal(errText(r), msg.mode, !!accounts) : errText(r));      // a Server that does not offer the mode says "mode must be one of ...": plain words instead
    if (r && r.type === "v2_term_error") { lastErr = why(); flash("err", lastErr); return null; }
    if (!r || r.ok === false || r.type !== "v2_term_ack") { lastErr = why(); flash("err", lastErr); return null; }
    if (okText) flash("", okText);
    return r;
  }

  const BEHIND = "Queued. It is sent after the message before it, while this window is open.";
  const FIRST_FAILED = "the message before it did not go through.";
  const planFbOn = (s) => !!(planFb && s && s.needs && s.needs.kind === "plan" && s.needs.at === planFb.at);
  async function send({ text, images, files = [] }) {
    const s = summary(); if (!s) return;
    if (readOnly()) return flash("err", readOnly());
    // a /command the chat cannot run well: hidden ones (sign-in, exit, ...), ones that open a full-screen menu, ones that need an argument, or one with pictures (lib/slashData.js)
    const sc = checkSlash(toolOfKind(accountKind(s.account || "")), text, { images: (images || []).length, files: (files || []).length });
    if (!sc.ok) return flash("err", sc.why);
    if (s.status === "needs_you" && planFbOn(s)) {      // plan feedback: pick the "Tell Claude what to change" line and type the text into Claude's feedback field (the server does both)
      const note = String(text || "").trim(); if (!note) return flash("err", "Type what " + who(s) + " should change first.");
      const id = curId, r = await call(answerMessage(id, planFb.n, note), "", 30000);
      if (r) { if (id === curId) planFb = null; dropDraft(id, note); composer.dropSent(images, files); draw(getState()); }
      return;
    }
    if (s.status === "needs_you") return flash("err", who(s) + " is waiting for your answer above. Answer it first.");
    if (s.status === "stopped") return flash("err", "This terminal is stopped. Resume it first.");
    const id = curId, mid = newMid(), b0 = box(), queue = b0.queue, paused = queue.isPaused(id) || (queue.list(id)[0] || {}).error === FIRST_FAILED, way = wayOf(b0);
    const took = () => { dropDraft(id, String(text || "").trim()); composer.dropSent(images, files); };      // only what went: the person may have typed the next message by the time the server answers
    const keep = (why, first = false, note = "") => {
      const q = queue.add(id, { text, images, files, first, note, mid });
      if (!q.ok) return flash("err", q.error);
      if (first && paused) queue.resume(id, FIRST_FAILED);      // it is in front of them now: what waited for it (or for the person, after Stop) goes after it, as when it is taken at once
      took(); b0.arm(); followUps.draw(); flash("", why);      // b0: the chat may be another Server's by the time a busy answer comes back
    };
    // One at a time: a second message sent behind one still on its way would be typed into whatever the tool shows by then, which may be a question. The one on its way is
    // still in the box (its pictures too) until the server has answered: Enter now means only what is new.
    const going = isBtw(text) ? null : way.get(id);
    if (going) {
      const rest = afterSent(text, going.text), more = { text: rest === null ? text : rest, images: (images || []).filter((p) => !going.images.has(p.data)), files: files.filter((f) => !going.files.has(f)) };
      if (!more.text && !more.images.length && !more.files.length) return;      // Enter pressed twice
      const q = queue.add(id, more); if (!q.ok) return flash("err", q.error);
      composer.setText(rest === null ? "" : going.text); composer.dropSent(more.images, more.files);
      b0.arm(); followUps.draw(); return flash("", BEHIND);
    }
    // Claude is working (or earlier messages are still queued, which go first): keep it and send it when the turn is over.
    // A paused queue (the person pressed Stop), or one that waits for a first message that failed, does not hold a new message back: it goes out now and the pause ends.
    // /btw is a side question Claude Code answers while its turn runs (owner, 2026-11-29): it goes in now, never into the queue.
    if (!isBtw(text) && (s.status === "running" || (!paused && queue.size(id)))) return keep("Queued. It is sent when " + who(s) + " finishes, while this window is open.");
    const mark = !way.has(id); if (mark) way.set(id, { text, images: new Set((images || []).map((p) => p.data)), files: new Set(files) });      // (a /btw may go while another is on its way)
    let r; try { r = await ws.call({ type: "v2_term_send", id, mid, text, images, ...(files.length ? { files } : {}) }); } finally { if (mark) way.delete(id); }
    if (r && r.type === "v2_term_ack" && r.ok !== false) { took(); if (paused) { queue.resume(id, FIRST_FAILED); b0.arm(); draw(getState()); } return; }
    if (r && r.type === "v2_term_error" && r.code === "busy") return keep(r.hold ? errText(r) + " Queued: it is sent by itself after that, while this window is open." : "The terminal is busy for a moment (a restart or a question). Queued: it is sent as soon as that is over, while this window is open.", true, r.hold ? errText(r) : "");   // the server knows better than the page's last poll
    // What was queued behind it must not go ahead of it: it waits for Retry, or until this one has gone.
    const next = mark && !isBtw(text) && !paused ? queue.list(id)[0] : null; if (next) { queue.fail(id, next.qid, FIRST_FAILED); followUps.draw(); }
    flash("err", errText(r));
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
  const createdAtOf = (st) => { const t = (st.v2terms || []).find((x) => x.id === curId); return (t && t.createdAt) || 0; };
  function loadZoom(stamp) { zoomStamp = stamp; zoom = zoomStore.get(zoomKey(curId), stamp); paintZoom(); raw.setScale(zoom.term); }
  function doZoom(action, which = zoomTab()) {
    const next = zoomApply(zoom[which], action);
    if (next === zoom[which]) return;      // at 50% or 200%, or already 100%: nothing changes
    zoom = { ...zoom, [which]: next };
    if (curId) zoomStore.set(zoomKey(curId), { [which]: next }, zoomStamp);
    if (which === "chat") paintZoom(); else raw.setScale(next);
    const inHead = head.contains(document.activeElement);
    draw(getState());      // the header's N% chip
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

  const ctx = viewContext({ ws, getState, nav, narrow, phone, readOnly, accounts, compact, outbox: box, get queue() { return box().queue; }, who, summary, rawStatus: () => ((getState().v2terms || []).find((t) => t.id === curId) || {}).status || "", changed, flash, call, errText, setTab,
    planFb: () => planFb, setPlanFb: (x) => { planFb = x; draw(getState()); if (x) composer.focus(); },
    zoomLevel: () => zoom[zoomTab()], zoomTab, doZoom,
    dropDraft,
    id: () => curId, tab: () => tab, doc: () => doc, lastErr: () => lastErr, redraw: () => draw(getState()), drawQueue: () => followUps.draw() });
  ctx.modelLink = modelLink;      // where this chat's model lists are asked (ui/termChips.js); null on a Linked Server below level 12
  onLists(() => { if (curId) draw(getState()); });
  // A note that went with a denial leaves the composer (or the stored draft, when another chat is on screen by now); anything written since stays.
  function dropDraft(id, text) {
    if (id === curId) return composer.dropText(text);
    const rest = afterSent(drafts.get(id), text); if (rest) drafts.set(id, rest); else if (rest === "") drafts.delete(id);
  }
  const carry = createCarryOn(ctx); ctx.carry = carry;              // "Carry on in a new chat": the header's account chip (desktop) or the composer's (phone, split window)
  const header = createTermHead(ctx, { head, tabs, tabsBar, onTogglePanel, onSplit, compact, panelOpen });
  const bannerView = createTermBanners(ctx, { banners });
  const chips = createTermChips(ctx, { composer });
  const needs = createTermNeeds(ctx, { needsHost, composer });
  const followUps = createFollowUps(ctx, { queueHost });
  for (const mq of compact ? [narrow] : [narrow, phone]) if (mq.addEventListener) mq.addEventListener("change", () => { if (curId) draw(getState()); });

  function setTab(v) {
    tab = v; tabs.setValue(v); chatPane.hidden = v !== "chat"; rawPane.hidden = v !== "term"; dock.hidden = v !== "chat";
    if (v === "term") raw.show(curId); else raw.hide();
    draw(getState());
    if (v === "chat") composer.refit();      // the keyboard may have come or gone while the box was hidden
  }

  // ---- transcript
  function drawLog(st, s) {
    const shown = withPendingFirst(buildTimeline(doc.items), doc.loaded ? pendingFirst.get(curId) : null, { status: s.status, answered: needs.answered(s) });      // the first message of a new chat shows at once, "sending…", until Claude has it
    if (shown.settled) pendingFirst.clear(curId);
    const entries = shown.entries;
    const live = s.status === "running";
    if (live) runTail.set({ since: runningSince(doc.items), step: runningStep(doc.items) });
    log.sync(entries, live ? runTail.el : null, { live: live || s.status === "needs_you" });      // waiting on a permission is still running: a call with no result has not been lost
    const none = !entries.length;
    empty.hidden = !none;
    if (none) {
      clear(empty);
      empty.append(...(!doc.loaded ? [h("b", null, doc.error || (st.conn === "open" ? "Loading the transcript…" : "Waiting for the connection…"))]
        : [h("b", null, "No messages in this terminal yet."), h("p", null, s.status === "stopped" ? "It has no session file to read. Resume it, or open the Terminal tab." : "Send the first message below, or watch it in the Terminal tab. The transcript appears once " + who(s) + " has written its session file.")]));
    }
    more.hidden = !(doc.truncatedBefore > 0);
    if (!more.hidden && changed("more", [doc.truncatedBefore, moreBusy])) { clear(more); more.append(h("button", { class: "btn btn--ghost", type: "button", disabled: moreBusy, onClick: loadMore }, moreBusy ? "Loading…" : doc.truncatedBefore > 500 ? "Show 500 earlier items (" + doc.truncatedBefore + " more before that)" : "Show " + doc.truncatedBefore + " earlier item" + (doc.truncatedBefore > 1 ? "s" : ""))); }
  }
  async function loadMore() {
    moreBusy = true; draw(getState());
    const id = curId, n = Math.min(20000, doc.items.length + Math.min(500, doc.truncatedBefore)); wantLimit = Math.max(wantLimit, n);      // 500 more each time
    const r = await net.getJson("/api/v2/term/" + encodeURIComponent(id) + "/transcript?limit=" + n);
    moreBusy = false;
    if (id !== curId) return;
    if (r && r.ok) doc = { ...doc, items: r.items, truncatedBefore: r.truncatedBefore || 0, stats: r.stats || doc.stats };
    else flash("err", "Could not load earlier messages.");
    draw(getState());
  }

  function draw(st) {
    const s = summary();
    if (!s) {
      for (const k of Object.keys(sigs)) delete sigs[k];
      clear(head); head.classList.remove("chd"); tabsBar.hidden = true; head.append(menuButton(), h("b", { class: "chat-title" }, st.termsLoaded ? "That terminal is gone" : "Loading…"));
      clear(banners); banners.hidden = true; needs.reset(); log.reset(); more.hidden = true; dock.hidden = true; chatPane.hidden = false; rawPane.hidden = true;
      empty.hidden = false; clear(empty);
      empty.append(h("b", null, st.termsLoaded ? "That terminal is not running." : "Looking for the terminal…"), h("p", null, st.termsLoaded ? "It may have been removed or the server restarted. Pick another chat from the sidebar." : ""),
        st.termsLoaded ? h("a", { class: "btn", href: "#/sessions" }, "Back to sessions") : null);
      return;
    }
    chatPane.hidden = tab !== "chat"; rawPane.hidden = tab !== "term"; dock.hidden = tab !== "chat";
    replayParked();
    header.draw(s); bannerView.draw(s); chips.draw(s); needs.draw(s); drawLog(st, s);
    composer.setRunning(s.status === "running");        // a message sent now is queued (follow-up) and goes in when the turn is over
    if (planFb && !planFbOn(s.status === "needs_you" ? s : null)) planFb = null;      // answered in the Terminal tab, or Claude moved on: back to the buttons
    composer.setPlaceholder(readOnly() ? (narrow.matches ? "Read only on this device" : readOnly()) : s.status === "needs_you" && planFb ? (narrow.matches ? "What should change?" : "Tell " + who(s) + " what to change") : s.status === "needs_you" ? (narrow.matches ? "Answer above first" : "Answer the question above first") : s.status === "stopped" ? (narrow.matches ? "Resume to message" : "Resume the terminal to message it") : s.status === "running" ? (narrow.matches ? "Queue a follow-up" : compact ? "Follow up (sent when done)" : who(s) + " is working. Type a follow-up: it is sent when " + who(s) + " finishes") : "Message " + who(s));
    box().pump(); followUps.draw(); drawNotes();
  }

  // ---- server events
  const mine = (m) => m && m.id === curId;
  bus.on("v2_term_snapshot", (m) => { if (!mine(m)) return; doc = { items: m.items || [], truncatedBefore: m.truncatedBefore || 0, stats: m.stats || null, loaded: true, error: "" }; setStats(curId, doc.stats); draw(getState()); log.scrollEnd(); });
  bus.on("v2_term_items", (m) => { if (!mine(m)) return; doc = { ...doc, items: upsertItems(doc.items, m.upserts), stats: m.stats || doc.stats }; if (m.stats) setStats(curId, doc.stats); draw(getState()); });      // fresh totals ride with every update: the Context tab reads them
  bus.on("v2_term_status", (m) => { if (mine(m)) draw(getState()); });
  bus.on("v2_term_created", (m) => { carry.created(m); });
  bus.on("v2_term_mode_note", (m) => { if (mine(m) && m.notAvailable) flash("", changeNote({ op: "mode", mode: m.mode, notAvailable: true, wanted: m.wanted }, m.wanted)); });      // Auto that did not take (a change queued while it worked, a chat started in Auto, Auto dropped late): no ack carries it
  bus.on("v2_term_error", (m) => { if (carry.failed(m)) return; if (mine(m) && m.op === "open") { doc = { ...doc, loaded: true, error: m.code === "no_such_terminal" ? "That terminal no longer exists." : m.error || "Could not open the terminal" }; draw(getState()); } });

  // Esc stops a running turn (the hint on Stop), on the Chat tab of the full-size chat only: the Terminal tab sends Esc to Claude Code itself, and an open
  // menu, sheet, popover, slide-over or drawer takes Esc first (those either stop the key or are checked here).
  if (!compact) document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.repeat || !curId || tab !== "chat" || !el.isConnected || openLayers()) return;
    if (el.closest("[hidden]") || document.querySelector(".app--sheet, .app--drawer")) return;
    const s = summary(); if (!s || s.status !== "running") return;
    e.preventDefault();
    const queue = box().queue; if (queue.size(curId)) queue.pause(curId);
    call({ type: "v2_term_interrupt", id: curId });
  });
  // Esc on the plan card's feedback step goes back to the three buttons (the page's one listener, addPlanEsc above).
  addPlanEsc(document, (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !planFb || !curId || tab !== "chat" || !el.isConnected || openLayers() || el.closest("[hidden]")) return;
    e.preventDefault(); planFb = null; draw(getState());
  });

  function close() { if (curId && opened) ws.send({ type: "v2_term_close", id: curId }); opened = false; raw.hide(); }

  return {
    el, composer,
    update(st) {
      const id = st.route.id;
      if (id !== curId) {
        if (curId) { drafts.set(curId, composer.getText()); close(); composer.dropFiles(); }      // a file uploaded for one chat can't go to another
        for (const k of Object.keys(sigs)) delete sigs[k];
        flashEl.hidden = true;
        planFb = null; curId = id; wantLimit = 300; doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" }; log.reset(); needs.reset(); header.reset();      // the previous chat's question card must not stay on the next chat
        composer.setText(drafts.get(id) || ""); tab = "chat"; tabs.setValue("chat"); opened = false;
        wantTerm = (st.route && st.route.tab) === "term";
        loadZoom(createdAtOf(st));      // a chat opens at the levels it was left at (100% when new)
      } else if (createdAtOf(st) && createdAtOf(st) !== zoomStamp) loadZoom(createdAtOf(st));      // the list came after the chat, or the id is a new chat now
      if (st.termsLoaded) { const live = (st.v2terms || []).map((t) => t.id); parked.prune(live); pendingFirst.prune(live); }
      if (st.conn !== "open") opened = false;
      if (curId && isTermId(curId) && st.conn === "open" && !opened) { opened = true; ws.send({ type: "v2_term_open", id: curId, limit: wantLimit }); }
      if (wantTerm && opened) { wantTerm = false; setTab("term"); return; }      // opened by link on the Terminal tab (sign-in chat): once, after the chat is open
      draw(st);
    },
    hide() { if (curId) { drafts.set(curId, composer.getText()); close(); curId = null; } },
    focus: () => composer.focus(),
    flashFor, attachNote,
  };
}
