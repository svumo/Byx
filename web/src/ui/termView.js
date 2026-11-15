// The chat for a Claude Code terminal (route #/sessions/t<N>). Two tabs over one process: Chat (the normalised transcript
// from the terminal bridge, with the composer) and Terminal (the raw screen). A permission or question dialog shows as an
// inline card with one button per numbered line on the screen; the header carries Stop (Esc) and the account chip opens the
// move-to-another-account sheet. Talks to the server over the shared /ws (v2_term_*) and the swap / transcript HTTP routes.
import "../term.css";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { chip, segmented, meter } from "../components.js";
import { createComposer } from "./composer.js";
import { createTermLog } from "./termChat.js";
import { createRawTerm } from "./termRaw.js";
import { openSwapSheet } from "./swapSheet.js";
import { getJson, postJson } from "../lib/socket.js";
import { baseName, accountColor, usageMap, relTime, duration } from "../lib/group.js";
import { statusInfo, upsertItems, buildTimeline, runningSince, pendingTool, inputPreview, needsView, answerMessage, failureView, suggestionFor, canSwapNow, swapTrail, guardView, swapOutcome } from "../lib/termData.js";

const MODE = { default: "Asks first", acceptEdits: "Edits allowed", plan: "Plan only", auto: "Auto" };

/** refreshTerms: re-reads GET /api/terminals into state.terms (that is where the usage guard's phase for each terminal comes from). */
export function createTermView({ ws, bus, getState, nav, refreshTerms = () => {} }) {
  let curId = null, tab = "chat", opened = false, sheet = null, flashTimer = 0, since = null, runText = null, moreBusy = false;
  const guardSeen = new Set();   // guard prompts (terminal + usage window) whose sheet has already been opened once; the banner reopens it
  let doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" };
  const drafts = new Map(), dismissed = new Set(), answering = new Map();   // answering: needs.at -> n pressed

  const log = createTermLog(), raw = createRawTerm();
  const composer = createComposer({ placeholder: "Message Claude", onFlash: (k, t) => flash(k, t), onSend: (x) => send(x) });
  const head = h("header", { class: "chat-head" }), banners = h("div", { class: "tbanners" });
  const more = h("div", { class: "tmore", hidden: true });
  const empty = h("div", { class: "term-note tempty", hidden: true });
  const chatPane = h("div", { class: "tpane" }, more, log.el, empty);
  const rawPane = h("div", { class: "tpane tpane--raw", hidden: true }, raw.el);
  const body = h("div", { class: "chat-body tbody" }, chatPane, rawPane);
  const flashEl = h("div", { class: "tflash", role: "status", hidden: true });
  const needsHost = h("div", { class: "tneeds-host" });
  const dock = h("div", { class: "dock" }, h("div", { class: "dock-in" }, needsHost, flashEl, composer.el));
  const tabs = segmented({ options: [{ value: "chat", label: "Chat" }, { value: "term", label: "Terminal" }], value: "chat", onChange: (v) => setTab(v) });
  const tabsBar = h("div", { class: "ttabs" }, tabs, h("span", { class: "ttabs-n" }, "Chat reads the transcript · Terminal is the raw screen"));
  const el = h("section", { class: "chat tchat", "aria-label": "Claude terminal chat" }, head, tabsBar, banners, body, dock);

  const runTail = h("div", { class: "trun" }, h("span", { class: "dot dot--running" }), h("span", null, "Running"));
  const summary = () => (getState().v2terms || []).find((t) => t.id === curId) || null;
  const guardRow = () => (((getState().terms || {}).terminals) || []).find((t) => t.id === curId) || null;   // the same terminal as GET /api/terminals reports it
  setInterval(() => { if (curId && document.visibilityState !== "hidden") refreshTerms(); }, 5000);          // the guard moves through compacting -> choose on its own

  function flash(kind, text) {
    flashEl.hidden = false; flashEl.className = "tflash" + (kind === "err" ? " err" : ""); flashEl.textContent = text;
    clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashEl.hidden = true; }, 7000);
  }
  const errText = (r) => (r && (r.error || (r.type === "v2_term_error" ? "the request failed" : ""))) || "the server did not answer";

  async function call(msg, okText) {
    const r = await ws.call(msg);
    if (r && r.type === "v2_term_error") { flash("err", errText(r)); return null; }
    if (!r || r.ok === false || r.type !== "v2_term_ack") { flash("err", errText(r)); return null; }
    if (okText) flash("", okText);
    return r;
  }

  async function send({ text, images }) {
    const s = summary(); if (!s) return;
    if (s.status === "needs_you") return flash("err", "Claude is waiting for your answer above. Answer it first.");
    if (s.status === "stopped") return flash("err", "This terminal is stopped. Resume it first.");
    const r = await call({ type: "v2_term_send", id: curId, text, images });
    if (r) { composer.clear(); drafts.delete(curId); }
  }

  // Rebuild a region only when what it shows changed: while Claude streams, items arrive every half second, and rebuilding a button
  // between a press and its release would eat the click.
  const sigs = {};
  const changed = (k, v) => { const s = JSON.stringify(v); if (sigs[k] === s) return false; sigs[k] = s; return true; };

  // ---- header
  function drawHead(st, s) {
    const acct = s.account || "", u = usageMap(st)[acct], trail = swapTrail(doc.items), stats = doc.stats;
    since = s.status === "running" ? runningSince(doc.items) || since || Date.now() : null;
    if (!changed("head", [s.status, s.title, s.name, s.project, s.cwd, s.model, acct, u && u.pct, stats && [stats.pct, stats.tokens, stats.partial], trail])) return;
    clear(head); runText = null;
    const info = statusInfo(s.status);
    const label = s.status === "running" ? "Running" : info.label;
    const pill = h("span", { class: "pill pill--" + info.pill, "aria-live": "polite" }, h("span", { class: "dot dot--" + info.dot }), (runText = h("span", null, label)));
    const proj = s.project;
    const usageBits = [];
    if (u) usageBits.push(h("span", { class: "hu", title: "Session limit (5h) of " + acct }, meter(u.pct), u.pct + "% · 5h"));
    if (stats && stats.window) usageBits.push(h("span", { class: "hu", title: Math.round(stats.tokens / 1000) + "k of " + Math.round(stats.window / 1000) + "k tokens" + (stats.partial ? " (only the newest part of a very large session was read)" : "") }, meter(stats.pct), stats.pct + "% context"));
    put(head,
      h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
      h("div", { class: "chat-title" }, h("b", null, s.title || s.name || "Claude terminal"),
        h("div", { class: "chat-sub" }, chip({ label: proj || baseName(s.cwd) || "Home", dot: proj ? "var(--proj)" : "var(--tx3)", title: s.cwd }), s.model ? chip({ label: s.model, title: "Model" }) : null)),
      h("span", { class: "grow" }),
      trail.length ? h("div", { class: "ttrail", title: "Accounts this chat has run on" }, ...trail.flatMap((a, i) => [
        h("span", { class: "ttrail-i" + (i === trail.length - 1 ? " now" : "") }, h("span", { class: "dot", style: { background: accountColor(a.name) } }), a.name, h("span", { class: "mono" }, a.note)),
        i < trail.length - 1 ? h("span", { class: "ttrail-a" }, "›") : null])) : null,
      ...usageBits, pill,
      s.status === "running" ? h("button", { class: "btn btn--stop", type: "button", title: "Interrupt: sends Esc to Claude", onClick: () => call({ type: "v2_term_interrupt", id: curId }) }, icon("stop", 14), "Stop") : null);
    tick();
  }
  function tick() { if (!runText) return; const s = summary(); runText.textContent = s && s.status === "running" ? (since ? "Running · " + duration(Date.now() - since) : "Running") : statusInfo(s && s.status).label; }
  setInterval(tick, 1000);

  function setTab(v) {
    tab = v; tabs.setValue(v); chatPane.hidden = v !== "chat"; rawPane.hidden = v !== "term"; dock.hidden = v !== "chat";
    if (v === "term") raw.show(curId); else raw.hide();
    draw(getState());
  }

  // ---- chips under the composer
  function drawChips(st, s) {
    const acct = s.account || "", u = usageMap(st)[acct];
    if (!changed("chips", [s.model, s.permissionMode, acct, u && u.pct, s.cwd])) return;
    const c = composer.chipsEl; clear(c);
    c.append(
      chip({ label: s.model || "Model", title: "Model this terminal started with (change it in the terminal)", disabled: true }),
      chip({ label: MODE[s.permissionMode] || s.permissionMode || "Asks first", title: "Permission mode", disabled: true }),
      acct ? chip({ label: [acct, u ? meter(u.pct, { small: true }) : null, u ? h("span", { class: "mono" }, u.pct + "%") : null, h("span", { class: "mono" }, "⇄")], dot: accountColor(acct), title: "Move this chat to another account", onClick: () => openSheet() })
        : chip({ label: "account unknown", title: "The server did not say which account this terminal runs on", disabled: true }),
      chip({ label: baseName(s.cwd) || "Home", title: s.cwd, disabled: true, dot: "var(--proj)" }));
  }

  // ---- banners: move suggestion, failure, stopped
  function drawBanners(st, s) {
    const acct = s.account || "", sug = acct ? suggestionFor(st.usageAll, acct) : null, key = sug ? s.id + ":" + sug.to : "";
    const gv = guardView(guardRow());
    if (!changed("banners", [s.status, s.failure, acct, sug, key && dismissed.has(key), gv])) return;
    clear(banners);
    const f = failureView(s.failure);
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
    const sig = nv ? JSON.stringify([s.needs.at, nv.buttons.map((b) => b.n + b.label), answering.get(s.needs.at) || 0, doc.items.length ? (pendingTool(doc.items) || {}).id : ""]) : "";
    if (sig === needsSig) return; needsSig = sig;
    clear(needsHost); if (!nv) return;
    const sent = answering.get(s.needs.at), tool = pendingTool(doc.items), prev = tool ? inputPreview(tool) : "";
    const card = h("div", { class: "tneeds", role: "group", "aria-label": "Claude needs you" },
      h("div", { class: "tneeds-h" }, h("span", { class: "dot dot--needs" }), h("b", null, nv.title), h("span", { class: "grow" }), h("span", { class: "tneeds-t" }, s.needs.at ? relTime(s.needs.at) === "now" ? "just now" : relTime(s.needs.at) + " ago" : "")),
      nv.message ? h("div", { class: "tneeds-m" }, nv.message) : null,
      tool ? h("div", { class: "tneeds-tool" }, h("span", { class: "lbl" }, tool.name), tool.label ? h("span", { class: "tlab" }, tool.label) : null) : null,
      prev && tool && prev !== tool.label ? h("pre", { class: "tneeds-pre" }, h("code", null, prev)) : null,
      nv.onScreen
        ? h("div", { class: "tneeds-b" }, ...nv.buttons.map((b) => h("button", { type: "button", class: "btn" + (b.primary ? " btn--primary" : "") + (b.danger ? " btn--danger" : ""), title: b.title, disabled: !!sent,
            onClick: async () => { answering.set(s.needs.at, b.n); needsSig = ""; drawNeeds(summary() || s); const r = await call(answerMessage(curId, b.n)); if (!r) { answering.delete(s.needs.at); needsSig = ""; drawNeeds(summary() || s); } } },
            h("span", { class: "mono nkey" }, String(b.n)), b.label)))
        : h("div", { class: "tneeds-b" }, h("span", { class: "tneeds-m" }, "The options could not be read from the screen. Answer it in the Terminal tab."), h("button", { class: "btn", type: "button", onClick: () => setTab("term") }, "Open Terminal")),
      sent ? h("div", { class: "tneeds-m" }, "Sent " + sent + ". Waiting for Claude to carry on.") : null);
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
    if (!more.hidden && changed("more", [doc.truncatedBefore, moreBusy])) { clear(more); more.append(h("button", { class: "btn btn--ghost", type: "button", disabled: moreBusy, onClick: loadMore }, moreBusy ? "Loading…" : "Show " + doc.truncatedBefore + " earlier item" + (doc.truncatedBefore > 1 ? "s" : ""))); }
  }
  async function loadMore() {
    moreBusy = true; draw(getState());
    const id = curId, n = Math.min(2000, doc.items.length + doc.truncatedBefore);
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
    const args = () => { const st = getState(), s = summary() || {}; return { id: curId, account: s.account || "", status: s.status, accounts: st.termAccounts || [], usage: usageMap(st), suggestion: suggestion || (s.account ? suggestionFor(st.usageAll, s.account) : null) }; };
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
      return { id: curId, account: r.account || "", accounts: tm.accounts || [], usage: tm.usage || [], guard: asking ? { percent: g.percent, kind: g.kind, compacted: g.compacted, error: g.error } : null };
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
      clear(head); head.append(h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)), h("b", { class: "chat-title" }, st.termsLoaded ? "That terminal is gone" : "Loading…"));
      tabsBar.hidden = true; clear(banners); banners.hidden = true; clear(needsHost); needsSig = ""; log.reset(); more.hidden = true; dock.hidden = true; chatPane.hidden = false; rawPane.hidden = true;
      empty.hidden = false; clear(empty);
      empty.append(h("b", null, st.termsLoaded ? "That terminal is not running." : "Looking for the terminal…"), h("p", null, st.termsLoaded ? "It may have been removed or the server restarted. Pick another chat from the sidebar." : ""),
        st.termsLoaded ? h("a", { class: "btn", href: "#/sessions" }, "Back to sessions") : null);
      return;
    }
    tabsBar.hidden = false; chatPane.hidden = tab !== "chat"; rawPane.hidden = tab !== "term"; dock.hidden = tab !== "chat";
    drawHead(st, s); drawBanners(st, s); drawChips(st, s); drawNeeds(s); drawLog(st, s);
    composer.setRunning(false);
    composer.setPlaceholder(s.status === "needs_you" ? "Answer the question above first" : s.status === "stopped" ? "Resume the terminal to message it" : s.status === "running" ? "Claude is working. You can still send a message" : "Message Claude");
    if (sheet) sheet.refresh();
    else guardAutoOpen();
  }

  // ---- server events
  const mine = (m) => m && m.id === curId;
  bus.on("v2_term_snapshot", (m) => { if (!mine(m)) return; doc = { items: m.items || [], truncatedBefore: m.truncatedBefore || 0, stats: m.stats || null, loaded: true, error: "" }; draw(getState()); log.scrollEnd(); });
  bus.on("v2_term_items", (m) => { if (!mine(m)) return; doc = { ...doc, items: upsertItems(doc.items, m.upserts) }; draw(getState()); });
  bus.on("v2_term_status", (m) => { if (mine(m)) draw(getState()); });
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
        curId = id; doc = { items: [], truncatedBefore: 0, stats: null, loaded: false, error: "" }; log.reset(); needsSig = ""; since = null;
        composer.setText(drafts.get(id) || ""); tab = "chat"; tabs.setValue("chat"); opened = false;
        refreshTerms();                                    // the guard's phase for this terminal (GET /api/terminals)
      }
      if (st.conn !== "open") opened = false;
      if (curId && st.conn === "open" && !opened) { opened = true; ws.send({ type: "v2_term_open", id: curId, limit: 300 }); }
      draw(st);
    },
    hide() { if (curId) { drafts.set(curId, composer.getText()); close(); curId = null; } },
    focus: () => composer.focus(),
  };
}
