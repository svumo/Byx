"use strict";
// The model and mode chips of a terminal. Both refuse a busy terminal with a plain sentence (v2/term-ops.js changeBlocked): a model is typed into the idle
// TUI as `/model <alias>` (the same typeLine path a slash command uses), a permission mode is a launch flag, so the terminal is stopped and resumed
// (same terminal id, same session file, so the conversation carries on) with the new `--permission-mode`.
// Split out of v2/terminal-bridge.js. The bridge looks up the terminal and its watcher and passes them in; errors are built by the bridge's own `bad(message, code)`.
//
//   const restarts = createRestarts({ terms, bad, sleep, log, hasTranscript, update, modelSettleMs, modelDialogMs, restartStopMs, restartReadyMs });
//   restarts.model(t, w, m, status) -> { op: "model", model, changed }       status: the terminal's chat status (statusOf)
//   restarts.mode(t, w, m, status)  -> { op: "mode", mode, restarted }
//   restarts.started(t, w, mode)    a chat that was just created or resumed in Auto (mode is what was asked for, not what followMode has recorded since): one footer read after its first
//                                   ready, the same note (v2_term_mode_note) once when it is not in Auto (an unreadable footer: the recorded mode, when it is no longer Auto); no note when the person
//                                   pressed a key in the Terminal tab after the start
//   restarts.leftAuto(w, t, real)   the footer follow saw a chat acked as Auto leave it: one note, only within the first seconds and only when the person pressed no key in the Terminal tab
//   restarts.busy(id)               true while a model or mode change is in flight for that terminal (nothing else may type into it)
//   restarts.pending(id)            { mode?, model? } waiting to go in (asked for while the terminal worked, waited for an answer or started), or null
// A change asked for while the terminal is busy (OPS.changeWaits) is not refused: it is queued and acked { queued: true }. A mode then goes in live with Shift+Tab as soon as
// Claude is working without a question on the screen (the footer line says when the wanted mode is reached; no restart, the turn carries on). Whatever is still owed when
// the terminal goes idle is applied the usual way (a mode restarts, a model is typed as /model). Auto never goes in or out with Shift+Tab (whether Auto is in the cycle depends on the
// account and Claude Code version, so a press cannot be proven safe): it always waits for the restart at idle, which also reads back whether Auto took.
const OPS = require("./term-ops");
const LISTS = require("./model-lists");
const { pickMoves } = require("../src/terminals/bridge/model.ts");
const { screenText, parseDialog } = require("./raw-dialog");

function createRestarts({ terms, bad, sleep, log = () => {}, allowBypass = () => false, hasTranscript = () => false, update = () => {}, modelSettleMs = 1000, modelDialogMs = 6000, restartStopMs = 8000, restartReadyMs = 30000,
  statusNow = null, watcher = null, queuedInClaude = () => false, footerMode = null, notify = () => {}, autoWatchMs = 20000, pendTickMs = 400, liveStepMs = 350, pendMaxMs = 60 * 60000 }) {
  const restarting = new Set();
  const pend = new Map();               // terminal id -> { mode?, model?, at, timer, busy, triedLive }
  // A chat that was told it is in Auto: the time. Claude Code checks Auto access after it starts and can drop out of Auto late (plan, model, fast mode or settings), so the
  // footer follow (leftAuto, called by the bridge's followMode) says so once when the chat leaves Auto on its own within autoWatchMs. No polling of its own.
  const autoAt = new Map();             // terminal id -> when it was acked as Auto
  const armAuto = (t) => { autoAt.set(t.id, Date.now()); };
  // A chat that was started or resumed in Auto and has not had its one footer read yet: terminal id -> a token. The bridge tick (followMode) records the real mode while the chat is still
  // starting, so t.permissionMode cannot say any more what was asked for; this does. A change of mode by the person (mode()) or a newer start replaces the token and so cancels the read.
  const askedAuto = new Map();
  // The note for a chat's subscribers (the ack of the person's own click is not enough: a queued change, a chat that was just started and a late drop have no ack to carry it).
  const say = (w, t, real, wanted) => { try { notify(w, { type: "v2_term_mode_note", id: t.id, mode: real, wanted, notAvailable: true }); } catch (e) { log("terminal bridge: " + t.id + ": mode note: " + String((e && e.message) || e).slice(0, 120)); } };
  const settled = (id) => {
    if (restarting.has(id)) throw bad("the terminal is being restarted; try again in a moment", "busy");
  };
  // Nothing else types into a terminal whose model or mode is being changed: `t.changing` tells the attachment notes (v2/attach-notes.js).
  const lock = (t) => { restarting.add(t.id); terms.setChanging(t.id, true); };
  const unlock = (t) => { restarting.delete(t.id); terms.setChanging(t.id, false); };
  // Claude Code asks "Switch model? ... the full history gets re-read" when the conversation already has history (it is cached for the current model). The person
  // already chose the model in the chip, so the "Yes, switch to ..." line is pressed. Only output written after the /model line was typed is looked at.
  // -> { ok: true } once Claude Code says "Set model to ..." (the dialog, when it came, was answered Yes), else { ok: false, why }. Nothing is recorded unless this is ok.
  async function confirmModelSwitch(t, mark) {
    let answered = false, last = "";
    for (const end = Date.now() + modelDialogMs; Date.now() < end; await sleep(150)) {
      const buf = String(t.buf || ""), fresh = buf.slice(-Math.min((t.outTotal || 0) - mark + 400, buf.length)), scr = screenText(fresh); last = scr;
      if (/set model to/i.test(scr)) return { ok: true };
      const bad1 = scr.match(/(?:unknown|invalid|unrecognized|unsupported)\s+model[^\n]{0,80}|model[^\n]{0,40}(?:not found|isn't available|is not available|unavailable)[^\n]{0,60}/i);
      if (bad1) return { ok: false, why: bad1[0].trim().slice(0, 120) };
      if (!answered && /switch\s*model\?/i.test(scr)) {
        const d = parseDialog(fresh), yes = d && d.options.find((o) => /^yes\b/i.test(o.label));
        if (yes) { terms.write(t.id, String(yes.n)); answered = true; }
      }
    }
    if (!answered && /switch\s*model\?/i.test(last)) terms.write(t.id, "\x1b");           // a question we could not answer: do not leave it open on the screen
    return { ok: false, why: answered ? "Claude Code did not confirm the change" : "Claude Code did not take the /model line" };
  }
  // A Copilot or Codex model is a launch flag (--model), so changing it restarts the terminal on the same session, like a mode change.
  async function copilotModel(t, w, c, status) {
    const old = t.model, wasLive = !!t.p, fresh = !hasTranscript(t);
    try { terms.setModel(t.id, c.model); } catch (e) { throw bad(String((e && e.message) || e).slice(0, 200), "failed"); }
    w.model = "";
    if (!wasLive) { setImmediate(() => update(w)); return { op: "model", model: c.model, changed: true, restarted: false }; }
    lock(t);
    let stuck = false;
    try {
      terms.kill(t.id);
      for (const end = Date.now() + restartStopMs; t.p && Date.now() < end;) await sleep(50);
      if (t.p) { stuck = true; throw new Error("the terminal did not stop"); }
      terms.resume(t.id, { fresh });
      try { await terms.waitReady(t, { timeoutMs: restartReadyMs }); }
      catch (e) { if (!t.p || (e && e.code === "not_logged_in")) throw e; log("terminal bridge: " + t.id + " is slow to start on " + c.model + ": " + String((e && e.message) || e).slice(0, 120)); }
    } catch (e) {
      const why = String((e && e.message) || e).slice(0, 160);
      try { terms.setModel(t.id, old); } catch { /* the terminal is gone */ }
      if (stuck) throw bad("the terminal did not stop, so it is still on the old model (nothing changed)", "failed");
      if (!t.p) { try { terms.resume(t.id, { fresh }); } catch (e2) { log("terminal bridge: could not restart " + t.id + ": " + String((e2 && e2.message) || e2).slice(0, 120)); } }
      setImmediate(() => update(w));
      throw bad("could not restart on " + c.model + ": " + why + (t.p ? "; the terminal is back on the old model" : "; the terminal is stopped, press Resume"), "failed");
    } finally { unlock(t); }
    setImmediate(() => update(w));
    return { op: "model", model: c.model, changed: true, restarted: true };
  }
  async function model(t, w, m, status) {
    const c = OPS.checkModel(m.model, t.account); if (!c.ok) throw bad(c.error);
    if (t.p && (OPS.changeWaits(status) || queuedInClaude(t.id)) && statusNow) { queue(t, "model", c.model); return { op: "model", model: c.model, changed: true, queued: true }; }
    const why = OPS.changeBlocked("model", status, t.account); if (why) throw bad(why, "busy");
    settled(t.id);
    if ((t.model || (OPS.kindOf(t.account) === "codex" ? "auto" : "")) === c.model && !pickMoves(t, c.model, LISTS.lists().peek(t.account))) return { op: "model", model: c.model, changed: false };
    if (OPS.modelIsFlag(t.account)) return copilotModel(t, w, c, status);
    const no = typeof terms.blocked === "function" ? terms.blocked(t.id) : ""; if (no) throw bad(no, "busy");      // unsent text in the input box, or a question: /model would be typed into it
    lock(t);                                                             // one change at a time; nothing else may type into the line while /model is going in
    let res;
    try {
      const mark = t.outTotal || 0;
      try { await terms.typeLine(t.id, "/model " + c.model); } catch (e) { throw e && e.code === "busy" ? bad(e.message, "busy") : e; }
      res = await confirmModelSwitch(t, mark);
      if (res.ok) await sleep(modelSettleMs);
    } finally { unlock(t); }
    if (!res.ok) throw bad("the model was not changed: " + res.why + ". Check the Terminal tab.", "failed");
    try { terms.setModel(t.id, c.model); } catch (e) { throw bad(String((e && e.message) || e).slice(0, 200), "failed"); }
    w.model = ""; setImmediate(() => update(w));
    return { op: "model", model: c.model, changed: true };
  }
  async function mode(t, w, m, status) {
    const c = OPS.checkMode(m.mode, allowBypass(), t.account); if (!c.ok) throw bad(c.error);
    autoAt.delete(t.id); askedAuto.delete(t.id);                          // a new change replaces whatever was being watched or still to be read
    if (t.p && (OPS.changeWaits(status) || queuedInClaude(t.id)) && statusNow) { queue(t, "mode", c.mode); return { op: "mode", mode: c.mode, queued: true, ...(m.answered ? { answered: true } : {}) }; }
    const why = OPS.changeBlocked("mode", status, t.account); if (why) throw bad(why, "busy");
    settled(t.id);
    const old = t.permissionMode, shown = w.permMode || old;
    if (old === c.mode && shown === c.mode) return { op: "mode", mode: c.mode, restarted: false };
    const wasLive = !!t.p, fresh = !hasTranscript(t);                     // a terminal that never got a message has no conversation to resume: start the same terminal again
    try { terms.setPermissionMode(t.id, c.mode); } catch (e) { throw bad(String((e && e.message) || e).slice(0, 200), "failed"); }
    w.permMode = null;
    if (!wasLive) { setImmediate(() => update(w)); return { op: "mode", mode: c.mode, restarted: false }; }
    lock(t);
    let stuck = false;                                                    // the old process never stopped: it is still running in the old mode
    try {
      terms.kill(t.id);
      for (const end = Date.now() + restartStopMs; t.p && Date.now() < end;) await sleep(50);
      if (t.p) { stuck = true; throw new Error("the terminal did not stop"); }
      terms.resume(t.id, { fresh });
      try { await terms.waitReady(t, { timeoutMs: restartReadyMs }); }
      catch (e) { if (!t.p || (e && e.code === "not_logged_in")) throw e; log("terminal bridge: " + t.id + " is slow to start in " + c.mode + " mode: " + String((e && e.message) || e).slice(0, 120)); }
    } catch (e) {
      const why = String((e && e.message) || e).slice(0, 160);
      w.permMode = null;
      // What is actually running decides what is recorded and what is said:
      //  - the old process would not stop: still the old mode (restore the record), nothing changed
      //  - a new process is running (it was started with the new mode; only the sign-in was missing): the new mode is the truth, keep it
      //  - otherwise (it did not start, or died): back to the old mode, and start it again so the terminal is not left stopped
      if (stuck) {
        try { terms.setPermissionMode(t.id, old); } catch { /* the terminal is gone */ }
        throw bad("the terminal did not stop, so it is still running in " + old + " mode (nothing changed)", "failed");
      }
      if (t.p && e && e.code === "not_logged_in") {
        setImmediate(() => update(w));
        throw bad("the terminal restarted in " + c.mode + " mode, but " + (t.account || "its account") + " is signed out: " + why + ". Sign it in, then carry on", "failed");
      }
      try { terms.setPermissionMode(t.id, old); } catch { /* the terminal is gone */ }
      if (!t.p) { try { terms.resume(t.id, { fresh }); } catch (e2) { log("terminal bridge: could not restart " + t.id + ": " + String((e2 && e2.message) || e2).slice(0, 120)); } }
      setImmediate(() => update(w));
      throw bad("could not restart in " + c.mode + " mode: " + why + (t.p ? "; the terminal is back in " + old + " mode" : "; the terminal is stopped, press Resume"), "failed");
    } finally { unlock(t); }
    // Claude Code starts in its own default when it does not know the wanted mode (no Auto on this account or version): one read of the footer, right after the restart,
    // says which mode it is really in. No footer on the screen (null) keeps the plain ack: no guessing, no polling. Claude Code only: Codex shows "? for shortcuts" in every
    // mode, which would read as default here.
    const real = footerMode && !OPS.modelIsFlag(t.account) ? await footer(t).catch(() => null) : null;
    if (real && real !== c.mode) {
      try { terms.setPermissionMode(t.id, real); } catch { /* the terminal is gone */ }
      w.permMode = null; setImmediate(() => update(w));
      return { op: "mode", mode: real, restarted: true, notAvailable: true, wanted: c.mode };
    }
    if (c.mode === "auto") armAuto(t);
    setImmediate(() => update(w));
    return { op: "mode", mode: c.mode, restarted: true };
  }

  // A chat that was STARTED in Auto (New chat, v2_term_create), or RESUMED after it was set to Auto while stopped (v2_term_resume), gets one footer read after its first ready, and the
  // same note when Claude Code is not in Auto. `mode` is what was asked for. Claude Code only. Nothing is waited for by the caller: the read runs on its own, and a footer that is not
  // on the screen says nothing. The bridge tick may already have recorded the real mode while the chat was starting; that does not matter, only what was asked for is compared.
  function started(t, w, mode) {
    if (mode !== "auto" || !footerMode || OPS.modelIsFlag(t.account)) return;
    const token = {}, since = Date.now(); askedAuto.set(t.id, token);
    (async () => {
      try { await terms.waitReady(t, { timeoutMs: restartReadyMs }); } catch { if (askedAuto.get(t.id) === token) askedAuto.delete(t.id); return; }
      if (askedAuto.get(t.id) !== token) return;                                       // the person moved on (another mode, a restart) or a newer start took over
      askedAuto.delete(t.id);
      if (restarting.has(t.id) || !t.p) return;                                         // a change is in flight, or it stopped
      const read = await footer(t).catch(() => null);
      // A footer that cannot be read at this one moment (a dialog, a notice on the line, a repaint) says nothing, but the bridge tick may already have recorded the real mode from a steady
      // footer while the chat was starting: a recorded mode that is no longer Auto is then the answer. Still Auto in the record: the late-drop watch (leftAuto) takes over.
      const real = read || (t.permissionMode && t.permissionMode !== "auto" ? t.permissionMode : null);
      if (real && real !== "auto") {
        if (read) { try { terms.setPermissionMode(t.id, real); } catch { return; } }
        w.permMode = null; setImmediate(() => update(w));
        if ((t.lastInputAt || 0) >= since) return;                                      // the person pressed a key in the Terminal tab since the start: theirs is the likelier cause, so no note (as in leftAuto)
        say(w, t, real, "auto");
      } else armAuto(t);
    })().catch((e) => log("terminal bridge: " + t.id + ": mode read after start: " + String((e && e.message) || e).slice(0, 120)));
  }
  // The footer follow (terminal-bridge.js followMode) saw a chat that was acked as Auto leave Auto: say so once, but only when it fell back by itself within the first seconds. A key the
  // person pressed in the Terminal tab since the ack (terms.write person: true stamps t.lastInputAt) is the likelier cause, so that ends the watch without a word.
  function leftAuto(w, t, real) {
    const at = autoAt.get(t.id); if (at == null) return false;
    autoAt.delete(t.id);
    if (Date.now() - at > autoWatchMs || (t.lastInputAt || 0) >= at) return false;
    say(w, t, real, "auto"); return true;
  }

  // ---- changes asked for while the terminal was busy
  function queue(t, what, value) {
    const p = pend.get(t.id) || { at: Date.now(), timer: null, busy: false, triedLive: false };
    p[what] = value; if (what === "mode") p.triedLive = false; p.at = Date.now();
    if (!p.timer) { p.timer = setInterval(() => { tick(t.id).catch((e) => log("terminal bridge: queued change for " + t.id + ": " + String((e && e.message) || e).slice(0, 160))); }, pendTickMs); if (p.timer.unref) p.timer.unref(); }
    pend.set(t.id, p);
  }
  const drop = (id) => { const p = pend.get(id); if (p && p.timer) clearInterval(p.timer); pend.delete(id); };
  // The footer's mode, read twice in a row the same (a half-painted frame says nothing); null when there is no footer on the screen.
  async function footer(t) { const a = footerMode(t); if (!a) return null; await sleep(120); return footerMode(t) === a ? a : null; }
  // Shift+Tab cycles Claude Code's permission modes while it works (bypass is in the cycle only when it was launched with --allow-dangerously-skip-permissions).
  // Auto is never switched this way, in or out: whether it is in the cycle depends on the account and the Claude Code version, and the footer can lag a press, so there is no way to
  // prove a press leaves the chat in a mode somebody chose. It is left to the restart at idle (mode()), which also reads back whether the wanted mode took.
  // -> true once the footer shows the wanted mode. Copilot and Codex have no such key here: false.
  async function liveMode(t, w, want) {
    if (!footerMode || OPS.modelIsFlag(t.account)) return false;
    if (want === "auto" || t.permissionMode === "auto" || w.permMode === "auto") return false;
    lock(t);
    try {
      for (let i = 0; i < 7; i++) {
        const now = await footer(t);
        if (!now) return false;
        if (now === want) { w.permMode = want; try { if (typeof terms.noteMode === "function") terms.noteMode(t.id, want); else terms.setPermissionMode(t.id, want); } catch { /* recorded by followMode later */ } return true; }
        if (now === "auto" && i === 0) return false;                                // the chat is in Auto although the record says otherwise: no key
        terms.write(t.id, "\x1b[Z");
        await sleep(liveStepMs);
      }
      return false;
    } finally { unlock(t); setImmediate(() => update(w)); }
  }
  async function tick(id) {
    const p = pend.get(id); if (!p || p.busy) return;
    const t = terms.get(id), w = t && watcher ? watcher(id) : null;
    if (!t || !w || Date.now() - p.at > pendMaxMs) { if (t) log("terminal bridge: dropped a queued change for " + id); drop(id); return; }
    if (restarting.has(id)) return;
    const st = t.p ? statusNow(w, t) : "stopped";
    p.busy = true;
    try {
      if (p.mode && st === "running" && !p.triedLive) {
        p.triedLive = true;
        // A newer mode can be queued while Shift+Tab is going in (queue() runs before the busy check): it is kept, and tried live on the next tick, instead of being dropped
        // with the one that just went in.
        const want = p.mode;
        if (await liveMode(t, w, want)) { log("terminal bridge: " + id + " switched to " + want + " mode while it works"); if (p.mode === want) delete p.mode; }
      }
      if (st === "needs_you") p.triedLive = false;                         // answered later: try live again on the next working stretch
      if ((st === "idle" || st === "failed" || st === "stopped") && !(t.p && queuedInClaude(id))) {      // a restart or /model would empty Claude's queue
        if (p.mode) { const v = p.mode; delete p.mode; const r = await mode(t, w, { mode: v }, st).catch((e) => log("terminal bridge: queued mode for " + id + " failed: " + String((e && e.message) || e).slice(0, 160))); if (r && r.notAvailable) say(w, t, r.mode, r.wanted); }      // no ack goes anywhere for a queued change: the note goes to whoever has the chat open
        if (p.model) {
          const v = p.model, st2 = t.p ? statusNow(w, t) : "stopped"; delete p.model;
          if (OPS.changeWaits(st2)) p.model = v;                            // the mode restart is still settling: next tick
          else await model(t, w, { model: v }, st2).catch((e) => { if (e && e.code === "busy") { if (!p.model) p.model = v; return; }      // not now (a question, unsent text in the box): the next tick
            log("terminal bridge: queued model for " + id + " failed: " + String((e && e.message) || e).slice(0, 160)); });
        }
      }
    } finally { p.busy = false; if (!p.mode && !p.model) drop(id); setImmediate(() => update(w)); }
  }

  return { model, mode, started, leftAuto, busy: (id) => restarting.has(id), pending: (id) => { const p = pend.get(id); return p && (p.mode || p.model) ? { ...(p.mode ? { mode: p.mode } : {}), ...(p.model ? { model: p.model } : {}) } : null; } };
}

module.exports = { createRestarts };
