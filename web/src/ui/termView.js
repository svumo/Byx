// The chat for a Claude Code terminal (route #/sessions/t<N>). Two tabs over one process: Chat (the normalised transcript
// from the terminal bridge, with the composer) and Terminal (the raw screen). A permission or question dialog shows as an
// inline card with one button per numbered line on the screen; the header carries Stop (Esc) and the account chip opens the
// move-to-another-account sheet. Talks to the server over the shared /ws (v2_term_*) and the swap / transcript HTTP routes.
import "../term.css";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, meter, menu, usageRefreshButton, staleBadge, menuButton } from "../components.js";
import { usageRowOf, updatedText, needsReauth, signedOutIds } from "../lib/usageView.js";
import { createFollowQueue, queueHint } from "../lib/termQueue.js";
import { modelItems, modeItems, modelChipLabel, modeLabel, changeBlocked, modelMessage, modeMessage, changeNote, kindOfAccount } from "../lib/termControls.js";
import { accountKind } from "../lib/accounts.js";
import { sharedReauth } from "./reauth.js";
import { createComposer } from "./composer.js";
import { createTermLog } from "./termChat.js";
import { createSideChat } from "./sideChat.js";
import { parseBtw, btwProblem } from "../lib/btw.js";
import { createRawTerm } from "./termRaw.js";
import { questionCard, planBlock, reviewBlock } from "./termForm.js";
import { openSwapSheet } from "./swapSheet.js";
import { getJson, postJson } from "../lib/socket.js";
import { baseName, accountColor, usageMap, relTime, duration } from "../lib/group.js";
import { isTermId, createNoteBox, statusInfo, upsertItems, buildTimeline, runningSince, pendingTool, inputPreview, needsView, answerMessage, formMessage, failureView, suggestionFor, canSwapNow, swapTrail, guardView, swapOutcome, continueDefault } from "../lib/termData.js";

const GUARD_BUSY = ["pausing", "compacting", "choose", "moving"];     // while the usage guard is working on a terminal nothing queued may be sent into it

/**
 * refreshTerms: re-reads GET /api/terminals into state.terms (that is where the usage guard's phase for each terminal comes from).
 * onTogglePanel: the details-panel button in the header (the panel itself is drawn by app.js).
 */
export function createTermView({ ws, bus, getState, nav, refreshTerms = () => {}, onTogglePanel = () => {}, setStats = () => {} }) {
  let sideSeen = false, curId = null, tab = "chat", opened = false, sheet = null, flashTimer = 0, since = null, runText = null, moreBusy = false, wantLimit = 300;      // wantLimit: how far back the person has paged (kept across a reconnect)
  const narrow = window.matchMedia ? window.matchMedia("(max-width: 899px)") : { matches: false };    // phone layout: one slim header row, the Chat/Terminal switch inside it, one row of chips under the composer
  const queue = createFollowQueue(), swapping = new Set();   // queue: follow-ups typed while Claude works; swapping: terminals an account move is running on
  const reauth = sharedReauth({ getState, refreshTerms, render: () => { if (curId) draw(getState()); } });     // the same instance Fleet uses: one sign-in per account, visible in both
  const guardSeen = new Set();   // guard prompts (terminal + usage window) whose sheet has already been opened once; the banner reopens it
  let doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" };
  const drafts = new Map(), dismissed = new Set(), answering = new Map();   // answering: needs.at -> n pressed

  const side = createSideChat({ ws, flash: (k, t) => flash(k, t) });
  const log = createTermLog(), raw = createRawTerm({ attach: async (id, images) => {      // a picture pasted on the Terminal tab: the server saves it, the tab types the path
    const r = await ws.call({ type: "v2_term_attach_image", id, images }, 20000);
    if (!r || r.type !== "v2_term_ack" || !Array.isArray(r.paths)) throw new Error(errText(r));
    return r.paths;
  } });
  const composer = createComposer({ placeholder: "Message Claude", onFlash: (k, t) => flash(k, t), onSend: (x) => send(x) });
  const head = h("header", { class: "chat-head" }), banners = h("div", { class: "tbanners" });
  const more = h("div", { class: "tmore", hidden: true });
  const empty = h("div", { class: "term-note tempty", hidden: true });
  const chatPane = h("div", { class: "tpane" }, more, log.el, empty);
  const rawPane = h("div", { class: "tpane tpane--raw", hidden: true }, raw.el);
  const body = h("div", { class: "chat-body tbody" }, chatPane, rawPane);
  const flashEl = h("div", { class: "tflash", role: "status", hidden: true });
  const needsHost = h("div", { class: "tneeds-host" }), queueHost = h("div", { class: "tqueue-host" }), notesHost = h("div", { class: "tnotes-host", "aria-label": "Attachment changes" });
  const dock = h("div", { class: "dock" }, h("div", { class: "dock-in" }, needsHost, notesHost, side.el, queueHost, flashEl, composer.el));
  const tabs = segmented({ options: [{ value: "chat", label: "Chat" }, { value: "term", label: "Terminal" }], value: "chat", onChange: (v) => setTab(v) });
  const el = h("section", { class: "chat tchat", "aria-label": "Claude terminal chat" }, head, banners, body, dock);

  const runTail = h("div", { class: "trun" }, h("span", { class: "dot dot--running" }), h("span", null, "Running"));
  const summary = () => (getState().v2terms || []).find((t) => t.id === curId) || null;
  const guardRow = () => (((getState().terms || {}).terminals) || []).find((t) => t.id === curId) || null;   // the same terminal as GET /api/terminals reports it
  setInterval(() => { if (curId && document.visibilityState !== "hidden") refreshTerms(); }, 5000);          // the guard moves through compacting -> choose on its own

  function flash(kind, text) {
    flashEl.hidden = false; flashEl.className = "tflash" + (kind === "err" ? " err" : ""); flashEl.textContent = text;
    clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashEl.hidden = true; }, 7000);
  }
  // One-off messages for a terminal that is not on screen yet (the new-chat screen starts a workflow, then opens the terminal). They are shown once the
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
    for (const n of mine) notesHost.append(h("div", { class: "achip" + (n.pending ? " pending" : ""), role: "status" }, h("span", { class: "dot", style: { background: n.pending ? "var(--warn)" : "var(--skill)" } }), String(n.text || "Attachments changed"), h("span", { class: "achip-s" }, n.pending ? "queued until Claude finishes" : "Claude told")));
  }
  function attachNote(m) {
    const id = String(m.chat); if (!attachNotes.has(id)) attachNotes.set(id, new Map());
    const mapOf = attachNotes.get(id), key = String(m.at || m.text);
    if (m.cancelled) mapOf.delete(key); else { mapOf.set(key, m); if (!m.pending) setTimeout(() => { if (mapOf.get(key) === m) { mapOf.delete(key); drawNotes(); } }, 20000); }
    if (id === curId) drawNotes();
  }
  const errText = (r) => (r && (r.error || (r.type === "v2_term_error" ? "the request failed" : ""))) || "the server did not answer";

  async function call(msg, okText, ms) {
    const r = await ws.call(msg, ms);
    if (r && r.type === "v2_term_error") { flash("err", errText(r)); return null; }
    if (!r || r.ok === false || r.type !== "v2_term_ack") { flash("err", errText(r)); return null; }
    if (okText) flash("", okText);
    return r;
  }

  // ---- the guard or an account move is working on a terminal: nothing queued may go into it meanwhile
  const guardRowOf = (id) => (((getState().terms || {}).terminals) || []).find((t) => t.id === id) || null;
  const held = (id) => swapping.has(id) || !!(guardRowOf(id) && guardRowOf(id).guard && GUARD_BUSY.includes(guardRowOf(id).guard.phase));

  async function send({ text, images }) {
    const s = summary(); if (!s) return;
    // /btw <question>: a side question to a forked, tool-less copy of the session. It is never queued, never typed into the terminal and never added to the chat,
    // so it is allowed while Claude is working or waiting for an answer.
    const btw = parseBtw(text);
    if (btw) { const why = btwProblem({ question: btw.question, images, status: s.status }); if (why) return flash("err", why); if (side.ask(btw.question)) { composer.clear(); drafts.delete(curId); } return; }
    if (s.status === "needs_you") return flash("err", "Claude is waiting for your answer above. Answer it first.");
    if (s.status === "stopped") return flash("err", "This terminal is stopped. Resume it first.");
    const id = curId, paused = queue.isPaused(id);
    const keep = (why) => {
      const q = queue.add(id, { text, images });
      if (!q.ok) return flash("err", q.error);
      composer.clear(); drafts.delete(id); drawQueue(getState()); flash("", why);
    };
    // Claude is working (or the guard / a move is busy, or earlier messages are still queued, which go first): keep it and send it when the turn is over.
    // A paused queue (the person pressed Stop) does not hold a new message back: it goes out now and the pause ends.
    if (s.status === "running" || (!paused && queue.size(id)) || held(id)) return keep("Queued. It is sent when Claude finishes, while this chat is open.");
    const r = await ws.call({ type: "v2_term_send", id, text, images });
    if (r && r.type === "v2_term_ack" && r.ok !== false) { composer.clear(); drafts.delete(id); if (paused) { queue.resume(id); draw(getState()); } return; }
    if (r && r.type === "v2_term_error" && r.code === "busy") return keep("The terminal is busy for a moment (usage limit, restart or a question). Queued: it is sent as soon as that is over, while this chat is open.");   // the server knows better than the page's last poll
    flash("err", errText(r));
  }

  // ---- queued follow-ups: sent one at a time, in order, once the terminal is idle (termQueue.js has the rules). Only the open chat sends.
  function pump() {
    const id = curId, s = summary(); if (!id || !s) return;
    queue.noteStatus(id, s.status);
    const it = queue.next(id, { status: s.status, held: held(id) });
    if (!it || !queue.begin(id, it.qid)) return;
    deliver(id, it, false);
  }
  // Put one queued message into the terminal. force: "Send now": the server presses Escape once if Claude is working, waits for it to stop, then sends (opSend in v2/terminal-bridge.js).
  function deliver(id, it, force) {
    (async () => {
      const r = await ws.call({ type: "v2_term_send", id, text: it.text, images: it.images, ...(force ? { force: true } : {}) }, force ? 20000 : undefined);       // a forced send waits for Claude to stop first
      if (r && r.type === "v2_term_ack" && r.ok !== false) queue.done(id, it.qid);
      else if (r && r.type === "v2_term_error" && r.code === "busy") { queue.defer(id, it.qid); if (force && id === curId) flash("err", errText(r)); }       // the guard / a restart / a question has the terminal: keep it, try again shortly
      else { const why = r && r.timeout ? "the server did not answer; check the transcript before sending it again" : errText(r); queue.fail(id, it.qid, why); if (id === curId) flash("err", "A queued message was not sent: " + why); }
      if (id === curId) draw(getState());
    })();
  }
  // "Send now" on a queued message: interrupt Claude if it is working and put this message in, ahead of the rest.
  function sendNow(qid) {
    const id = curId, s = summary(); if (!id || !s) return;
    if (s.status === "needs_you") return flash("err", "Claude is waiting for your answer above. Answer it first.");
    if (s.status === "stopped") return flash("err", "This terminal is stopped. Resume it first.");
    const it = queue.sendNow(id, qid, { held: held(id) });
    if (!it) return flash("err", "That cannot be sent right now: another message is on its way, or the account limit is being handled.");
    if (!queue.begin(id, it.qid)) return;
    drawQueue(getState()); deliver(id, it, s.status === "running");
  }
  setInterval(() => { if (curId && queue.size(curId)) { pump(); drawQueue(getState()); } }, 1000);
  function drawQueue(st) {
    const items = curId ? queue.list(curId) : [], s = summary(), paused = curId ? queue.isPaused(curId) : false, err = (items.find((i) => i.error) || {}).error || "";
    const hint = queueHint({ status: s && s.status, held: curId ? held(curId) : false, paused, error: err });
    const canNow = !!s && (s.status === "running" || s.status === "idle" || s.status === "failed") && !(curId && held(curId)) && !items.some((i) => i.sending);     // Send now: not over an open question, a stopped terminal, or while the guard holds it
    if (!changed("queue", [curId, items.map((i) => [i.qid, i.sending, i.error]), paused, hint, canNow])) return;
    clear(queueHost); queueHost.hidden = !items.length; if (!items.length) return;
    const id = curId;
    queueHost.append(h("div", { class: "tqueue", role: "group", "aria-label": "Queued messages" },
      h("div", { class: "tqueue-h" }, h("b", null, "Queued (" + items.length + ")"), h("span", { class: "tqueue-t" }, hint), h("span", { class: "grow" }),
        err ? h("button", { class: "btn", type: "button", onClick: () => { queue.resume(id); draw(getState()); } }, "Retry") : null,
        h("button", { class: "btn btn--ghost", type: "button", onClick: () => { queue.clear(id); draw(getState()); } }, "Clear")),
      ...items.map((it) => h("div", { class: "tqueue-i" + (it.error ? " err" : "") },
        h("span", { class: "tqueue-x" }, (it.images && it.images.length ? "[" + it.images.length + " image" + (it.images.length > 1 ? "s" : "") + "] " : "") + it.text),
        h("button", { class: "btn tqueue-n", type: "button", disabled: !canNow || it.sending, title: s && s.status === "running" ? "Stop Claude's current turn and send this now" : "Send this now", onClick: () => sendNow(it.qid) }, "Send now"),
        h("button", { class: "btn btn--ghost tqueue-c", type: "button", disabled: it.sending, "aria-label": "Cancel this queued message", title: it.sending ? "Already being sent" : "Cancel this queued message", onClick: () => { queue.cancel(id, it.qid); draw(getState()); } }, it.sending ? "Sending…" : "Cancel")))));
  }

  // Rebuild a region only when what it shows changed: while Claude streams, items arrive every half second, and rebuilding a button
  // between a press and its release would eat the click.
  const sigs = {};
  const changed = (k, v) => { const s = JSON.stringify(v); if (sigs[k] === s) return false; sigs[k] = s; return true; };

  // ---- header
  function drawHead(st, s) {
    const acct = s.account || "", u = usageMap(st)[acct], trail = swapTrail(doc.items), stats = doc.stats;
    since = s.status === "running" ? runningSince(doc.items) || since || Date.now() : null;
    const urow = usageRowOf(st, acct);
    if (!changed("head", [narrow.matches, s.status, s.title, s.name, s.project, s.cwd, s.model, acct, u && u.pct, urow && [urow.stale, urow.signedOut, urow.at, urow.source], st.usageBusy, stats && [stats.pct, stats.tokens, stats.partial, stats.usd], trail, (st.chatRuns || {})[s.id]])) return;
    const run = (st.chatRuns || {})[s.id];
    clear(head); runText = null;
    const info = statusInfo(s.status);
    const label = s.status === "running" ? "Running" : info.label;
    const pill = h("span", { class: "pill pill--" + info.pill, "aria-live": "polite" }, h("span", { class: "dot dot--" + info.dot }), (runText = h("span", null, label)));
    const proj = s.project;
    const usageBits = [];
    if (acct) usageBits.push(h("span", { class: "hu", title: (u ? (u.win === "7d" ? "7-day limit" : "Session limit (5h)") + " of " + acct + " · " : acct + " · ") + updatedText(urow) }, u ? [meter(u.pct), u.pct + "% · " + (u.win || "5h")] : null, staleBadge(urow), usageRefreshButton(st)));
    if (stats && stats.window) usageBits.push(h("span", { class: "hu", title: Math.round(stats.tokens / 1000) + "k of " + Math.round(stats.window / 1000) + "k tokens" + (stats.partial ? " (only the newest part of a very large session was read)" : "") }, meter(stats.pct), stats.pct + "% context"));
    if (stats && stats.usd != null) usageBits.push(h("span", { class: "hu mono", title: stats.aic.toFixed(2) + " AI credits this session" + (stats.estimated ? " (estimated)" : "") }, (stats.estimated ? "~$" : "$") + stats.usd.toFixed(2)));
    const stopBtn = s.status === "running" ? h("button", { class: "btn btn--stop", type: "button", title: "Interrupt: sends Esc to Claude", "aria-label": "Stop", onClick: () => { if (queue.size(curId)) queue.pause(curId); call({ type: "v2_term_interrupt", id: curId }); } }, icon("stop", 14), h("span", { class: "btn-t" }, "Stop")) : null;   // Stop means stop: queued follow-ups wait for "Send now" (or Clear)
    // The chat's workflow run: tap to open it. When the run waits on you it says what for (questions before planning, or an approval).
    const runChip = run ? chip({ label: run.waiting ? [run.waiting === "questions" ? "Questions for you" : run.waiting === "blocked" ? "Blocked: needs a permission answer" : "Approval needed", " · open run"] : [run.name || "Workflow", " · Run ", String(run.runId).slice(-6)],
      dot: run.waiting ? "var(--warn)" : "var(--live)", on: !!run.waiting, title: run.waiting ? "The workflow run is waiting on you. Open it to answer." : "This chat started a workflow run. Open it to follow every step.",
      onClick: () => { location.hash = "#/workflows/run/" + encodeURIComponent(run.runId); } }) : null;
    const menuBtn = menuButton();
    const panelBtn = h("button", { class: "iconbtn", type: "button", "aria-label": "Details: files, context, processes", title: "Details and files", onClick: onTogglePanel }, icon("panel", 18));
    const titleEl = (kids) => h("div", { class: "chat-title" }, h("b", null, s.title || s.name || "Claude terminal"), h("div", { class: "chat-sub" }, ...kids));
    const projChip = chip({ label: proj || baseName(s.cwd) || "Home", dot: proj ? "var(--proj)" : "var(--tx3)", title: s.cwd });
    if (narrow.matches) {
      // Phone: the title with project + status under it, Stop, and the Chat/Terminal switch. The model, mode and account are the chips under the composer; the
      // account trail is the "moved to" dividers in the chat (and the account sheet), so none of it is shown twice here.
      put(head, menuBtn, titleEl([projChip, runChip, pill]), h("span", { class: "grow" }), stopBtn, panelBtn, tabs);
    } else {
      // Desktop: two quiet lines on the left (title; then the project, the account's usage and the context meter), and on the right only what you act on: the status, Stop,
      // the details panel and the Chat/Terminal switch. The model, mode and account are the chips under the composer and the details panel; the account history is the
      // "moved to" dividers in the chat. The usage meter's tooltip names the account.
      put(head, menuBtn, titleEl([projChip, runChip, ...usageBits]), h("span", { class: "grow" }),
        pill, stopBtn,
        panelBtn,
        tabs);       // the Chat/Terminal switch is the last thing in the header, flush right
    }
    tick();
  }
  function tick() { if (!runText) return; const s = summary(); runText.textContent = s && s.status === "running" ? (since ? (narrow.matches ? "" : "Running · ") + duration(Date.now() - since) : "Running") : statusInfo(s && s.status).label; }
  setInterval(tick, 1000);
  if (narrow.addEventListener) narrow.addEventListener("change", () => { if (curId) draw(getState()); });

  function setTab(v) {
    tab = v; tabs.setValue(v); chatPane.hidden = v !== "chat"; rawPane.hidden = v !== "term"; dock.hidden = v !== "chat";
    if (v === "term") raw.show(curId); else raw.hide();
    draw(getState());
  }

  // ---- chips under the composer
  function drawChips(st, s) {
    const acct = s.account || "", u = usageMap(st)[acct];
    const urow = usageRowOf(st, acct);
    if (!changed("chips", [narrow.matches, s.model, s.permissionMode, s.status, acct, u && u.pct, urow && [urow.stale, urow.signedOut], s.cwd])) return;
    const c = composer.chipsEl; clear(c);
    const modelWhy = changeBlocked("model", s.status, acct), modeWhy = changeBlocked("mode", s.status, acct), cop = kindOfAccount(acct) === "copilot";
    put(c,
      chip({ label: [modelChipLabel(acct, s.model || (cop ? "auto" : "")), " ", icon("chevron", 12)], title: modelWhy || (cop ? "Change the model (the terminal restarts and the conversation carries on)" : "Change the model (typed into the terminal as /model)"), onClick: (e) => (modelWhy ? flash("err", modelWhy) : openModelMenu(e.currentTarget, s)) }),
      chip({ label: [modeLabel(s.permissionMode), " ", icon("chevron", 12)], title: modeWhy || "Change the permission mode (the terminal restarts and the conversation carries on)", onClick: (e) => (modeWhy ? flash("err", modeWhy) : openModeMenu(e.currentTarget, s)) }),
      cop ? chip({ label: [acct, h("span", { class: "mono" }, "⇄")], dot: accountColor(acct), title: "Hand this chat off to Claude (a new terminal with a summary; this one is kept)", onClick: () => openSheet() })
      : acct ? chip({ label: [acct, u ? meter(u.pct, { small: true }) : null, u ? h("span", { class: "mono" }, u.pct + "%") : null, staleBadge(urow), h("span", { class: "mono" }, "⇄")], dot: accountColor(acct), title: "Move this chat to another account", onClick: () => openSheet() })
        : chip({ label: "account unknown", title: "The server did not say which account this terminal runs on", disabled: true }),
      narrow.matches ? null : chip({ label: baseName(s.cwd) || "Home", title: s.cwd, disabled: true, dot: "var(--proj)" }));     // on a phone the project is already under the title
  }

  function openModelMenu(anchor, s) {
    menu(anchor, [{ title: "Model" }, ...modelItems(s.account, s.model)], async (it) => {
      if (it.value === s.model) return;
      flash("", "Switching to " + it.label + "…");
      const r = await call(modelMessage(curId, it.value));
      if (r) flash("", changeNote(r, it.label));
    });
  }
  function openModeMenu(anchor, s) {
    menu(anchor, [{ title: "Permission mode" }, ...modeItems(s.permissionMode, s.account)], async (it) => {
      if (it.value === s.permissionMode) return;
      flash("", "Restarting in " + it.label + " mode…");
      const r = await call(modeMessage(curId, it.value), "", 60000);                           // stop, resume, wait until Claude is ready again
      if (r) flash("", changeNote(r, it.value));
    });
  }

  // ---- banners: move suggestion, failure, stopped
  function drawBanners(st, s) {
    const acct = s.account || "", sug = acct ? suggestionFor(st.usageAll, acct) : null, key = sug ? s.id + ":" + sug.to : "";
    const gv = guardView(guardRow()), urow = usageRowOf(st, acct), out = needsReauth(urow);
    if (!changed("banners", [s.status, s.failure, acct, sug, key && dismissed.has(key), gv, out, out && reauth.sig(st, acct)])) return;
    const a = typeof document !== "undefined" ? document.activeElement : null;
    if (a && a.tagName === "INPUT" && banners.contains(a)) { delete sigs.banners; return; }   // someone is typing the sign-in code: redraw once they leave the field
    clear(banners);
    const f = failureView(s.failure);
    if (out) {                                              // the usage service says this account's login is gone: sign it in again from here (the same flow as Fleet > Accounts)
      banners.append(h("div", { class: "tbanner tbanner--err tbanner--reauth", role: "alert" }, h("span", { class: "dot dot--failed" }),
        h("span", { class: "tb-t" }, h("b", null, acct + " is signed out. "), h("span", null, "Sign it in again to keep using it here, or move this chat to another account.")),
        reauth.block(st, acct)));
    }
    if (gv) {                                                // the usage guard (terminal-guard.js): compacting, asking, moving, moved here / away
      const asking = gv.phase === "choose";
      banners.append(h("div", { class: "tbanner" + (asking ? " tbanner--warn" : ""), role: asking ? "alert" : "status" }, h("span", { class: "dot dot--" + (asking ? "needs" : gv.tone === "wait" ? "running" : "idle") }),
        h("span", { class: "tb-t" }, h("b", null, gv.title + " "), h("span", null, gv.text), gv.error ? h("span", { class: "tb-err" }, " " + gv.error) : null),
        asking ? h("button", { class: "btn btn--primary", type: "button", onClick: () => openGuardSheet() }, "Pick an account") : null,
        asking ? h("button", { class: "btn btn--ghost", type: "button", onClick: () => stayOnAccount() }, "Stay on " + (acct || "this account")) : null));
    }
    if (f) {
      banners.append(h("div", { class: "tbanner tbanner--err", role: "alert" }, h("span", { class: "dot dot--failed" }),
        h("span", { class: "tb-t" }, h("b", null, f.title + ". "), h("span", null, f.message || "")),
        f.kind !== "error" && s.status !== "running" ? h("button", { class: "btn", type: "button", onClick: () => openSheet() }, "Move to another account") : null));
    } else if (!gv && sug && canSwapNow(s.status) && s.status !== "stopped" && !dismissed.has(key)) {
      banners.append(h("div", { class: "tbanner tbanner--warn" }, h("span", { class: "dot dot--needs" }),
        h("span", { class: "tb-t" }, h("b", null, acct + " is at " + sug.fromPct + "% of its 5h limit. "), h("span", null, sug.to + " has " + (100 - sug.toPct) + "% free. Move this chat so it doesn't stop mid-task.")),
        h("button", { class: "btn btn--primary", type: "button", onClick: () => openSheet(sug) }, "Move to " + sug.to),
        h("button", { class: "btn btn--ghost", type: "button", onClick: () => { dismissed.add(key); draw(getState()); } }, "Dismiss")));
    }
    if (s.status === "stopped") {
      banners.append(h("div", { class: "tbanner" }, h("span", { class: "dot dot--stopped" }), h("span", { class: "tb-t" }, h("b", null, "This terminal has no running process. "), h("span", null, "The history below is read from its session file. Resume starts Claude again" + (acct ? " on " + acct : "") + ".")),
        h("button", { class: "btn btn--primary", type: "button", onClick: () => call({ type: "v2_term_resume", id: curId }, "Resuming…") }, "Resume")));
    }
    banners.hidden = !banners.childElementCount;
  }

  // ---- the permission / question card
  let needsSig = "";
  function drawNeeds(s) {
    const nv = needsView(s.status === "needs_you" ? s.needs : null);
    const isForm = !!(nv && nv.kind === "question" && nv.form);       // a form keeps its card while it is being sent: the selection must stay visible
    const asks = !!nv && (nv.kind === "question" || nv.kind === "plan" || nv.kind === "review");     // Claude's own questions: the pending tool is the question itself, not worth a line
    const sig = nv ? JSON.stringify([s.needs.at, nv.kind, nv.buttons.map((b) => b.n + b.label), isForm ? nv.form.questions.map((q) => q.question + "|" + q.options.map((o) => o.label).join(",")) : 0, nv.plan ? nv.plan.length : 0, nv.review ? nv.review.answers.map((a) => a.answer) : 0, isForm ? 0 : answering.get(s.needs.at) || 0, !asks && doc.items.length ? (pendingTool(doc.items) || {}).id : ""]) : "";
    if (sig === needsSig) return; needsSig = sig;
    clear(needsHost); if (!nv) return;
    const at = s.needs.at, sent = answering.get(at), tool = asks ? null : nv.held ? { name: nv.held.tool, label: "" } : pendingTool(doc.items), prev = nv.held ? nv.held.preview : tool ? inputPreview(tool) : "";      // held by the hook: the request itself says what is being asked
    const pickDigit = async (n, note) => { answering.set(at, n); needsSig = ""; drawNeeds(summary() || s); const r = await call(answerMessage(curId, n, note)); if (!r) { answering.delete(at); needsSig = ""; drawNeeds(summary() || s); } return !!r; };
    // Deny with a note: pressing the Deny line ends the prompt (Claude Code returns to its normal input), so the note goes in as the next message. It is queued first
    // and sent by the queue once Claude is idle, like any follow-up; if the denial itself fails the note is taken back out.
    const denyNote = (n, sentNow) => {
      const input = h("input", { type: "text", class: "tneeds-note", placeholder: "Or tell Claude what to do instead", maxlength: "2000", "aria-label": "Note to send to Claude with the denial", disabled: !!sentNow });
      const go = h("button", { type: "button", class: "btn btn--danger", disabled: true }, "Deny and send note");
      const submit = async () => {
        const text = input.value.trim(); if (!text || go.disabled) return;
        if (nv.via === "hook") { go.disabled = true; await pickDigit(n, text); return; }       // the hook hands the reason to Claude with the denial: nothing to queue
        const q = queue.add(curId, { text, images: [] }); if (!q.ok) return flash("err", q.error);
        go.disabled = true; drawQueue(getState());
        if (!(await pickDigit(n))) { queue.cancel(curId, q.item.qid); drawQueue(getState()); }
      };
      input.addEventListener("input", () => { go.disabled = !input.value.trim() || !!sentNow; });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
      go.addEventListener("click", submit);
      return h("div", { class: "tneeds-note-row" }, input, go);
    };
    let body;
    if (isForm) {
      const fc = questionCard({ form: nv.form, sent, onTerminal: () => setTab("term"), onSubmit: async (answers) => {
        answering.set(at, "form"); fc.lock("Typing your answer into the terminal…");
        const r = await call(formMessage(curId, answers, nv.form.page), "", 45000);       // up to a few seconds a question: each key waits for the screen to follow
        if (!r) { answering.delete(at); fc.unlock(); }
      } });
      if (sent) fc.lock("Sent. Waiting for Claude to carry on.");
      body = fc.el;
    } else if (nv.kind === "plan" && nv.onScreen) body = planBlock(nv, { sent, onPick: pickDigit });
    else if (nv.kind === "review" && nv.onScreen) body = reviewBlock(nv, { sent, onPick: pickDigit });
    else if (nv.onScreen) {
      const row = h("div", { class: "tneeds-b" }, ...nv.buttons.map((b) => h("button", { type: "button", class: "btn" + (b.primary ? " btn--primary" : "") + (b.danger ? " btn--danger" : ""), title: b.title, disabled: !!sent, onClick: () => pickDigit(b.n) },
        h("span", { class: "mono nkey" }, String(b.n)), b.label)));
      body = nv.denyN ? h("div", { class: "tneeds-w" }, row, denyNote(nv.denyN, sent)) : row;
    }
    else body = h("div", { class: "tneeds-b" }, h("span", { class: "tneeds-m" }, "The options could not be read from the screen. Answer it in the Terminal tab."), h("button", { class: "btn", type: "button", onClick: () => setTab("term") }, "Open Terminal"));
    const card = h("div", { class: "tneeds", role: "group", "aria-label": "Claude needs you" },
      h("div", { class: "tneeds-h" }, h("span", { class: "dot dot--needs" }), h("b", null, nv.title), h("span", { class: "grow" }), h("span", { class: "tneeds-t" }, at ? relTime(at) === "now" ? "just now" : relTime(at) + " ago" : "")),
      nv.message && !isForm ? h("div", { class: "tneeds-m" }, nv.message) : null,
      tool ? h("div", { class: "tneeds-tool" }, h("span", { class: "lbl" }, tool.name), tool.label ? h("span", { class: "tlab" }, tool.label) : null) : null,
      prev && tool && prev !== tool.label ? h("pre", { class: "tneeds-pre" }, h("code", null, prev)) : null,
      body,
      sent && !isForm ? h("div", { class: "tneeds-m" }, "Sent " + sent + ". Waiting for Claude to carry on.") : null);
    needsHost.append(card);
  }

  // ---- transcript
  function drawLog(st, s) {
    const entries = buildTimeline(doc.items);
    runTail.lastChild.textContent = "Running" + (s.account ? " on " + s.account : "");
    log.sync(entries, s.status === "running" ? runTail : null);
    const none = !entries.length;
    empty.hidden = !none;
    if (none) {
      clear(empty);
      empty.append(...(!doc.loaded ? [h("b", null, doc.error || (st.conn === "open" ? "Loading the transcript…" : "Waiting for the connection…"))]
        : [h("b", null, "No messages in this terminal yet."), h("p", null, s.status === "stopped" ? "It has no session file to read. Resume it, or open the Terminal tab." : "Send the first message below, or watch it in the Terminal tab. The transcript appears once Claude has written its session file.")]));
    }
    more.hidden = !(doc.truncatedBefore > 0);
    if (!more.hidden && changed("more", [doc.truncatedBefore, moreBusy])) { clear(more); more.append(h("button", { class: "btn btn--ghost", type: "button", disabled: moreBusy, onClick: loadMore }, moreBusy ? "Loading…" : doc.truncatedBefore > 500 ? "Show 500 earlier items (" + doc.truncatedBefore + " more before that)" : "Show " + doc.truncatedBefore + " earlier item" + (doc.truncatedBefore > 1 ? "s" : ""))); }
  }
  async function loadMore() {
    moreBusy = true; draw(getState());
    const id = curId, n = Math.min(20000, doc.items.length + Math.min(500, doc.truncatedBefore)); wantLimit = Math.max(wantLimit, n);      // 500 more each time
    const r = await getJson("/api/v2/term/" + encodeURIComponent(id) + "/transcript?limit=" + n);
    moreBusy = false;
    if (id !== curId) return;
    if (r && r.ok) doc = { ...doc, items: r.items, truncatedBefore: r.truncatedBefore || 0, stats: r.stats || doc.stats };
    else flash("err", "Could not load earlier messages.");
    draw(getState());
  }

  // ---- swap sheet
  function openSheet(suggestion) {
    if (sheet) { sheet.refresh(); return; }
    const args = () => {
      const st = getState(), s = summary() || {}, claude = st.termAccounts || [], cur = s.account || "";
      const curCop = accountKind(cur) === "copilot";
      // Claude <-> Copilot is a hand-off (a new terminal), so Copilot is listed beside the Claude accounts, and a Copilot chat lists only the Claude ones.
      const accounts = curCop ? claude.map((a) => ({ name: String(a.name || a), loggedIn: a.loggedIn, kind: "claude", handoff: true })) : [...claude, { name: "copilot", loggedIn: null, kind: "copilot", handoff: true }];
      return { id: curId, account: s.account || "", status: s.status, accounts, usage: usageMap(st), suggestion: suggestion || (s.account && !curCop ? suggestionFor(st.usageAll, s.account) : null),
        continueDefault: continueDefault(s), reauth: { ids: signedOutIds(st.usageAll, [s.account, ...accounts.map((a) => String(a.name || a))].filter(Boolean)), block: (id) => reauth.block(getState(), id) } };
    };
    sheet = openSwapSheet({
      bus, args, onClose: () => { sheet = null; },
      onDone(out) {
        flash("", out.note);
        if (!out.stayed) nav("#/sessions/" + encodeURIComponent(out.id));
      },
    });
  }

  // The same sheet in guard mode: the guard has compacted this terminal and is waiting for the account to carry on with.
  function openGuardSheet() {
    if (sheet) { sheet.refresh(); return; }
    const args = () => {
      const st = getState(), r = guardRow() || {}, g = r.guard || {}, tm = st.terms || {}, asking = (guardView(guardRow()) || {}).phase === "choose";
      return { id: curId, account: r.account || "", accounts: [...(tm.accounts || []), { name: "copilot", kind: "copilot", handoff: true }], usage: tm.usage || [], guard: asking ? { percent: g.percent, kind: g.kind, compacted: g.compacted, error: g.error } : null };
    };
    sheet = openSwapSheet({ bus, args, mode: "guard", onClose: () => { sheet = null; }, onDone: afterGuardAnswer });
  }
  function afterGuardAnswer(out) {
    flash("", out.note); refreshTerms();
    if (!out.stayed) { ws.send({ type: "v2_term_list" }); nav("#/sessions/" + encodeURIComponent(out.id)); }
  }
  async function stayOnAccount() {                         // the banner's own "Stay": answer "" without opening the sheet
    const out = swapOutcome(await postJson("/api/v2/term/" + encodeURIComponent(curId) + "/swap", { to: "", reason: "guard" }), curId);
    if (!out.ok) return flash("err", out.error);
    afterGuardAnswer(out);
  }
  // A new guard question for the terminal on screen opens the sheet once; closing it ("Decide later") leaves the banner to reopen it.
  function guardAutoOpen() {
    const gv = guardView(guardRow());
    if (!gv || gv.phase !== "choose" || sheet || guardSeen.has(gv.key)) return;
    guardSeen.add(gv.key); openGuardSheet();
  }

  function draw(st) {
    const s = summary();
    if (!s) {
      for (const k of Object.keys(sigs)) delete sigs[k];
      clear(head); head.append(menuButton(), h("b", { class: "chat-title" }, st.termsLoaded ? "That terminal is gone" : "Loading…"));
      clear(banners); banners.hidden = true; clear(needsHost); needsSig = ""; log.reset(); more.hidden = true; dock.hidden = true; chatPane.hidden = false; rawPane.hidden = true;
      empty.hidden = false; clear(empty);
      empty.append(h("b", null, st.termsLoaded ? "That terminal is not running." : "Looking for the terminal…"), h("p", null, st.termsLoaded ? "It may have been removed or the server restarted. Pick another chat from the sidebar." : ""),
        st.termsLoaded ? h("a", { class: "btn", href: "#/sessions" }, "Back to sessions") : null);
      return;
    }
    chatPane.hidden = tab !== "chat"; rawPane.hidden = tab !== "term"; dock.hidden = tab !== "chat";
    replayParked();
    drawHead(st, s); drawBanners(st, s); drawChips(st, s); drawNeeds(s); drawLog(st, s);
    composer.setRunning(s.status === "running");        // a message sent now is queued (follow-up) and goes in when the turn is over
    composer.setPlaceholder(s.status === "needs_you" ? "Answer the question above first" : s.status === "stopped" ? "Resume the terminal to message it" : s.status === "running" ? (narrow.matches ? "Follow-up: sent when Claude finishes" : "Claude is working. Type a follow-up: it is sent when Claude finishes") : "Message Claude");
    pump(); drawQueue(st); drawNotes();
    if (sheet) sheet.refresh();
    else guardAutoOpen();
  }

  // ---- server events
  const mine = (m) => m && m.id === curId;
  bus.on("v2_term_snapshot", (m) => { if (!mine(m)) return; doc = { items: m.items || [], truncatedBefore: m.truncatedBefore || 0, stats: m.stats || null, loaded: true, error: "" }; setStats(curId, doc.stats); draw(getState()); log.scrollEnd(); });
  bus.on("v2_term_items", (m) => { if (!mine(m)) return; doc = { ...doc, items: upsertItems(doc.items, m.upserts), stats: m.stats || doc.stats }; if (m.stats) setStats(curId, doc.stats); draw(getState()); });      // fresh totals ride with every update: the Context tab reads them
  bus.on("v2_term_status", (m) => { if (mine(m)) draw(getState()); });
  bus.on("v2_term_swap", (m) => {                       // an account move is running on this terminal: queued messages wait until it is over
    if (!m || !m.id) return;
    if (m.step === "done" || m.step === "failed") setTimeout(() => { swapping.delete(m.id); if (m.id === curId) draw(getState()); }, 4000);   // a few seconds more: the carry-on message goes in first
    else swapping.add(m.id);
  });
  bus.on("v2_term_error", (m) => { if (mine(m) && m.op === "open") { doc = { ...doc, loaded: true, error: m.code === "no_such_terminal" ? "That terminal no longer exists." : m.error || "Could not open the terminal" }; draw(getState()); } });

  function close() { if (curId && opened) ws.send({ type: "v2_term_close", id: curId }); opened = false; raw.hide(); }

  return {
    el, composer,
    update(st) {
      const id = st.route.id;
      if (id !== curId) {
        if (curId) { drafts.set(curId, composer.getText()); close(); }
        for (const k of Object.keys(sigs)) delete sigs[k];
        flashEl.hidden = true; if (sheet) sheet.close();
        curId = id; wantLimit = 300; doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" }; log.reset(); needsSig = ""; since = null;
        composer.setText(drafts.get(id) || ""); tab = "chat"; tabs.setValue("chat"); opened = false;
        refreshTerms();                                    // the guard's phase for this terminal (GET /api/terminals)
        side.show(id);
      }
      if (st.termsLoaded) { const live = (st.v2terms || []).map((t) => t.id); parked.prune(live); queue.prune(live); }
      if (st.conn !== "open") opened = false; else if (!sideSeen) { sideSeen = true; side.reload(); }
      if (st.conn !== "open") sideSeen = false;
      if (curId && isTermId(curId) && st.conn === "open" && !opened) { opened = true; ws.send({ type: "v2_term_open", id: curId, limit: wantLimit }); }
      draw(st);
    },
    hide() { if (curId) { drafts.set(curId, composer.getText()); close(); curId = null; } },
    focus: () => composer.focus(),
    flashFor, attachNote,
  };
}
