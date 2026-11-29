// The status machine: starting -> idle <-> busy, plus "needs you" (needsInput) and the held permission request. It moves on the hook events (Claude Code's own, or the
// other CLIs' translated into the same: agents/*.ts poll), on the permission hook's request files (terminal-perm.js), on the screen (a dialog answered in the raw tab),
// and on an Esc that stops a turn (no hook fires for that). Other modules (the bridge) change a record only through the verbs here.
import fs from "node:fs";
import DIALOG from "../../v2/dialog.js";
import turnFailure from "../../turn-failure.js";
import type { Agent } from "./agents/types.ts";
import type { HookEvent, Lazy, Msg, Term } from "./types.ts";

const { failureKind, failureMessage } = turnFailure;

export interface StatusDeps {
  get: (id: unknown) => Term | null;
  agentOf: (t: Term) => Agent;
  notify: (t: Term, msg: Msg) => void;
  info: (t: Term) => Record<string, unknown>;
  persist: () => void;
  log: (s: string) => void;
}

export function createStatus(d: StatusDeps) {
  const { get, notify, info, persist, log } = d;
  const state = (t: Term): void => notify(t, { type: "state", info: info(t) });
  const touch = (t: Term): void => { t.lastActiveAt = Date.now(); persist(); };
  const shownMemo = new WeakMap<Term, { rows: readonly string[]; shown: boolean }>();      // permPoll: was a dialog on these rows

  // An old event (replayed from the events file at start-up) may name a session file in a folder that is not on this machine: a row carried over from another computer
  // or OS. It does not replace a session file that is there. A live session's new file may not exist yet, but its folder does.
  // (its folder cut at either separator: path.dirname on Linux reads a whole C:\... path as one name in ".")
  const staleTranscript = (t: Term, p: string): boolean => { try { return !!t.transcript && fs.existsSync(t.transcript) && !fs.existsSync(String(p).replace(/[\\/][^\\/]*$/, "")); } catch { return false; } };
  function onEvent(t: Term, ev: HookEvent): void {
    t.lastEventAt = Date.now();
    if (ev.session_id && ev.session_id !== t.sid && /^[0-9a-f-]{36}$/i.test(ev.session_id) && d.agentOf(t).adoptsSid) { t.sid = ev.session_id; persist(); }
    if (ev.transcript_path && ev.transcript_path !== t.transcript && !staleTranscript(t, ev.transcript_path)) t.transcript = ev.transcript_path;
    const k = ev.hook_event_name;
    if (k === "Abort") { if (t.status === "busy") { t.status = "idle"; t.idleSince = Date.now(); } t.needsInput = null; }
    else if (k === "PermissionResolved") { if (t.needsInput && !/^screen_/.test(String(t.needsInput.type))) t.needsInput = null; }
    else if (k === "ModelChange" || k === "ModeChange") { /* read from the events file by the bridge */ }
    else if (k === "SessionStart") { t.sessionStarted = true; t.idleSince = Date.now(); if (t.status === "starting") { t.status = "idle"; state(t); } }
    else if (k === "UserPromptSubmit") { t.status = "busy"; t.needsInput = null; t.promptId = ev.prompt_id || null; t.lastPrompt = String(ev.prompt || "").slice(0, 2000); t.turnStart = ev.t || Date.now(); }
    else if (k === "Stop") {
      t.status = "idle"; t.idleSince = Date.now(); t.needsInput = null; t.needsLogin = false; t.turns++; t.lastText = typeof ev.last_assistant_message === "string" ? ev.last_assistant_message : t.lastText; touch(t);
    }
    else if (k === "StopFailure") {
      t.status = "idle"; t.needsInput = null; const msg = failureMessage(ev), kind = failureKind(ev); t.lastError = msg.slice(0, 500);
      if (kind === "auth") t.needsLogin = true;
    }
    else if (k === "Notification") {
      const kind = String(ev.notification_type || ""), msg = String(ev.message || "");
      if (!t.permReq && (kind === "permission_prompt" || kind === "elicitation_dialog" || /permission|approve|needs your/i.test(msg))) {      // (a request held for the chat already says it, and its card must not be replaced by the screen's)
        t.needsInput = { type: kind || "permission_prompt", message: msg.slice(0, 300), at: Date.now() }; state(t);
      }
    }
    else if (k === "SessionEnd") { /* the process exit handler does the cleanup */ }
    state(t);
  }
  // node-pty on Windows reports pid 0 right after spawn and the real pid a few hundred ms later: keep t.pid equal to the live child's pid.
  function syncPid(t: Term): boolean {
    const live = t.p && t.p.pid > 0 ? t.p.pid : null;
    if (live === t.pid) return false;
    const first = !t.pid; t.pid = live; persist();
    if (live) { log("terminal " + t.id + " pid=" + live + (first ? "" : " (changed)")); state(t); }
    return true;
  }

  // ---- permission prompts held for the chat (terminal-perm.js): the hook's request becomes needsInput (type "permission_hook"); answerPermission() writes the answer back
  function permPoll(t: Term, o: Lazy = {}): void {
    if (!t.perm) return;
    t.perm.touch(o);
    const r = t.perm.poll(o);
    if (r && (!t.permReq || t.permReq.rid !== r.rid || !t.needsInput)) {      // (!needsInput: a keystroke in the raw tab cleared it, but nothing is on that screen to answer: the hook is still holding)
      t.permReq = t.permReq && t.permReq.rid === r.rid ? Object.assign(t.permReq, r) : r;      // (same request: keep what the screen watch has learned about it)
      if (!t.needsInput || !t.needsInput.hook) { t.needsInput = { type: "permission_hook", hook: true, message: "Allow " + (r.tool || "this tool") + (r.label ? ": " + r.label : "") + "?", at: r.at }; state(t); }
    } else if (!r && t.permReq) {
      t.permReq = null; if (t.needsInput && t.needsInput.hook) { t.needsInput = null; state(t); }
    }
    // Claude Code shows its own dialog beside the hook, and an answer given THERE (the raw Terminal tab) does not stop the hook. So: once the dialog has been seen on the screen and
    // is then gone for a moment, the question was answered elsewhere; hand the hook back (it prints nothing) and drop the card.
    const p = t.permReq;
    if (p && t.screen) {
      let shown = false; try { const rows = t.screen.lines(), m = shownMemo.get(t); shown = m && m.rows === rows ? m.shown : !!DIALOG.parseScreen(rows); shownMemo.set(t, { rows, shown }); } catch { /* no rows: unknown */ }      // an unchanged screen (v2/screen.js) is not parsed again
      if (shown) { p.seen = true; p.gone = 0; }
      else if (p.seen && (p.gone = (p.gone || 0) + 1) >= 4) { t.perm.answer(p.rid, { behavior: "defer" }); t.permReq = null; t.needsInput = null; state(t); }
    }
  }
  /** Answer the held permission request: via "allow" | "always" | "deny" | "defer". false when nothing is held. */
  function answerPermission(id: unknown, { via, message }: { via?: string; message?: string } = {}): boolean {
    const t = get(id); if (!t || !t.perm || !t.permReq) return false;
    const behavior = via === "deny" ? "deny" : via === "defer" ? "defer" : via === "allow" || via === "always" ? "allow" : null; if (!behavior) return false;
    if (via === "always" && !t.permReq.canAlways) return false;
    const ok = t.perm.answer(t.permReq.rid, { behavior, message, always: via === "always" }); if (!ok) return false;
    t.permReq = null; t.needsInput = null; state(t);
    return true;
  }
  const permRequest = (id: unknown) => { const t = get(id); return t && t.permReq ? t.permReq : null; };

  // What other modules may do to a terminal's state. They call these; none of them assigns to the record itself (the record is this file's to keep consistent).
  // The needs-input flag also comes from the screen (v2/terminal-bridge.js reads Claude's own question forms off it; the hooks do not announce them all).
  const flagNeeds = (id: unknown, flag: Term["needsInput"]): boolean => { const t = get(id); if (!t || t.needsInput || !flag) return false; t.needsInput = flag; return true; };
  const clearNeeds = (id: unknown, { screenOnly = false } = {}): boolean => { const t = get(id); if (!t || !t.needsInput) return false; if (screenOnly && !/^screen_/.test(String(t.needsInput.type))) return false; t.needsInput = null; return true; };
  const setChanging = (id: unknown, on: unknown): void => { const t = get(id); if (t) t.changing = !!on; };     // the bridge is typing /model or restarting in another mode: nothing else types into the terminal meanwhile
  const takeInterrupted = (id: unknown): boolean => { const t = get(id); if (!t || !t.interruptedAt) return false; t.interruptedAt = 0; return true; };     // true once per interrupt: the stopped prompt is back in the input box and must be cleared before a new message

  // Esc: stops the turn in progress. Claude Code fires no Stop hook for that (and Codex's turn_aborted line may come late), so a terminal still marked busy a moment later is set back to idle.
  // The one Esc rule (used by Stop in the chat). person: a person asked for it from the chat, so the answer to any open prompt is Esc (the flag goes) and the stopped prompt
  // is remembered (takeInterrupted). settleMs: how long to wait for a Stop hook that never comes. onSettled: called after that wait, whatever it found.
  function pressEsc(t: Term, { person = false, settleMs = 2000, onSettled }: { person?: boolean; settleMs?: number; onSettled?: () => void } = {}): void {
    const ts = t.turnStart; try { if (t.p) t.p.write(d.agentOf(t).interruptKey); } catch {}      // Copilot: Ctrl+C once stops a running turn (Esc does nothing there)
    if (person) { t.needsInput = null; t.interruptedAt = Date.now(); }
    const tm = setTimeout(() => {
      if (t.p && t.status === "busy" && t.turnStart === ts) { t.status = "idle"; t.idleSince = Date.now(); t.needsInput = null; state(t); }
      if (onSettled) { try { onSettled(); } catch {} }
    }, settleMs); if (tm.unref) tm.unref();
  }
  function interrupt(id: unknown, opts: { person?: boolean; settleMs?: number; onSettled?: () => void } = {}): boolean { const t = get(id); if (!t || !t.p) return false; pressEsc(t, opts); return true; }

  return { onEvent, syncPid, permPoll, answerPermission, permRequest, flagNeeds, clearNeeds, setChanging, takeInterrupted, interrupt };
}
