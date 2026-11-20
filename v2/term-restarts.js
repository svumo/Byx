"use strict";
// The model and mode chips of a terminal. Both refuse a busy terminal with a plain sentence (v2/term-ops.js changeBlocked): a model is typed into the idle
// TUI as `/model <alias>` (the same typeLine path /compact uses), a permission mode is a launch flag, so the terminal is stopped and resumed
// (same terminal id, same session file, so the conversation carries on) with the new `--permission-mode`.
// Split out of v2/terminal-bridge.js. The bridge looks up the terminal and its watcher and passes them in; errors are built by the bridge's own `bad(message, code)`.
//
//   const restarts = createRestarts({ terms, bad, sleep, log, moving, guardHolds, hasTranscript, update, modelSettleMs, modelDialogMs, restartStopMs, restartReadyMs });
//   restarts.model(t, w, m, status) -> { op: "model", model, changed }       status: the terminal's chat status (statusOf)
//   restarts.mode(t, w, m, status)  -> { op: "mode", mode, restarted }
//   restarts.busy(id)               true while a model or mode change is in flight for that terminal (nothing else may type into it)
const OPS = require("./term-ops");
const { screenText, parseDialog } = require("./raw-dialog");

function createRestarts({ terms, bad, sleep, log = () => {}, moving = () => false, guardHolds = [], hasTranscript = () => false, update = () => {}, modelSettleMs = 1000, modelDialogMs = 6000, restartStopMs = 8000, restartReadyMs = 30000 }) {
  const restarting = new Set();
  const settled = (id) => {
    if (moving(id) || restarting.has(id)) throw bad("the terminal is being moved or restarted; try again in a moment", "busy");
    const t = terms.get(id), gp = t && t.guard && t.guard.phase; if (guardHolds.includes(gp)) throw bad("the usage guard is working on this terminal; try again in a moment", "busy");
  };
  // The guard (terminal-guard.js) also types into terminals: it skips one whose model or mode is being changed, which `t.changing` tells it.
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
  // A Copilot model is a launch flag (--model), so changing it restarts the terminal on the same session, like a mode change. "auto" = no flag.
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
    const c = OPS.checkModel(t.account, m.model); if (!c.ok) throw bad(c.error);
    const why = OPS.changeBlocked("model", status, t.account); if (why) throw bad(why, "busy");
    settled(t.id);
    if ((t.model || (OPS.kindOf(t.account) === "copilot" ? "auto" : "")) === c.model) return { op: "model", model: c.model, changed: false };
    if (OPS.kindOf(t.account) === "copilot") return copilotModel(t, w, c, status);
    lock(t);                                                             // one change at a time; nothing else (not the guard either) may type into the line while /model is going in
    let res;
    try {
      const mark = t.outTotal || 0;
      await terms.typeLine(t.id, "/model " + c.model);
      res = await confirmModelSwitch(t, mark);
      if (res.ok) await sleep(modelSettleMs);
    } finally { unlock(t); }
    if (!res.ok) throw bad("the model was not changed: " + res.why + ". Check the Terminal tab.", "failed");
    try { terms.setModel(t.id, c.model); } catch (e) { throw bad(String((e && e.message) || e).slice(0, 200), "failed"); }
    w.model = ""; setImmediate(() => update(w));
    return { op: "model", model: c.model, changed: true };
  }
  async function mode(t, w, m, status) {
    const c = OPS.checkMode(m.mode, t.account); if (!c.ok) throw bad(c.error);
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
    setImmediate(() => update(w));
    return { op: "mode", mode: c.mode, restarted: true };
  }
  return { model, mode, busy: (id) => restarting.has(id) };
}

module.exports = { createRestarts };
