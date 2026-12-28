// The status machine: starting -> idle <-> busy, plus "needs you" (needsInput) and the held permission request. It moves on the hook events (Claude Code's own, or the
// other CLIs' translated into the same: agents/*.ts poll), on the permission hook's request files (terminal-perm.js), on the screen (a dialog answered in the raw tab),
// and on an Esc that stops a turn (no hook fires for that). Other modules (the bridge) change a record only through the verbs here.
import fs from "node:fs";
import READING from "../../v2/screen-reading.js";
import turnFailure from "../../server/turn-failure.js";
import { settleNote } from "./bridge/model.ts";
import { forgetTaken, promptTaken } from "./input.ts";
import { movedPast } from "./asked.ts";
import type { Agent } from "./agents/types.ts";
import type { HookEvent, Lazy, Msg, PermReq, Term } from "./types.ts";

const { failureKind, failureMessage } = turnFailure;
const TURN_MOVES = new Set(["Stop", "StopFailure", "UserPromptSubmit", "Abort", "PermissionResolved"]);

export interface StatusDeps {
  get: (id: unknown) => Term | null;
  agentOf: (t: Term) => Agent;
  notify: (t: Term, msg: Msg) => void;
  info: (t: Term) => Record<string, unknown>;
  persist: () => void;
  log: (s: string) => void;
}

// The one tool that also needs the engine to have seen its question (v2/chrome-tool.js): noted per request, used once, good for 6 minutes.
const ASKED_TOOL = "mcp__byx-browser__open_my_chrome", ASKED_MS = 6 * 60 * 1000;
const OVER_MS = 1200;      // how long the screen must show the prompt is over before a held request is handed back

// A question that was refused, or that the turn moved past, leaves no note behind (one with no rid: whichever is noted). The rid stays, so it is not noted again.
const dropAsk = (t: Term, rid?: string): void => { if (t.chromeAsk && (!rid || t.chromeAsk.rid === rid)) t.chromeAsk.at = 0; };
// The same when the main turn moves on: a background sub-agent's question stays open then, like its card.
const dropMainAsk = (t: Term): void => { if (!t.chromeAsk?.agent) dropAsk(t); };
// The hook is done but Claude Code's own dialog may still be open (handed to the Terminal tab, or the hook gave up): the note's time starts again.
// A sub-agent's question that a new prompt has passed goes instead. One allowed in the chat needs no dialog: its time runs on from the question.
const keepAsk = (t: Term, rid: string): void => { const a = t.chromeAsk; if (a && a.at && a.rid === rid && !a.allowed) a.at = a.agent && a.prompted ? 0 : Date.now(); };
// A new prompt: the main turn's question is over. A sub-agent's stays while its hook holds it (permPoll), or once it was allowed in the chat: its call is on its way.
const promptAsk = (t: Term): void => { const a = t.chromeAsk; if (!a) return; if (!a.agent || (t.permReq?.rid !== a.rid && !a.allowed)) dropAsk(t); else a.prompted = true; };
// The person stopped, or something interrupted: whoever asked before that asks again.
const stoppedAsk = (t: Term, at: number): void => { t.stoppedAt = Math.max(t.stoppedAt || 0, at); if (t.chromeAsk && t.chromeAsk.since <= at) dropAsk(t); };

export function createStatus(d: StatusDeps) {
  const { get, notify, info, persist, log } = d;
  const state = (t: Term): void => notify(t, { type: "state", info: info(t) });
  const touch = (t: Term): void => { t.lastActiveAt = Date.now(); persist(); };

  // An old event (replayed from the events file at start-up) may name a session file in a folder that is not on this machine: a row carried over from another computer
  // or OS. It does not replace a session file that is there. A live session's new file may not exist yet, but its folder does.
  // (its folder cut at either separator: path.dirname on Linux reads a whole C:\... path as one name in ".")
  const staleTranscript = (t: Term, p: string): boolean => { try { return !!t.transcript && fs.existsSync(t.transcript) && !fs.existsSync(String(p).replace(/[\\/][^\\/]*$/, "")); } catch { return false; } };
  function onEvent(t: Term, ev: HookEvent): void {
    t.lastEventAt = Date.now();
    const other = !!ev.session_id && ev.session_id !== t.sid && t.sessionStarted;      // /resume in the CLI itself: another conversation
    if (ev.session_id && ev.session_id !== t.sid && /^[0-9a-f-]{36}$/i.test(ev.session_id) && d.agentOf(t).adoptsSid) { t.sid = ev.session_id; persist(); }
    if (ev.transcript_path && ev.transcript_path !== t.transcript && !staleTranscript(t, ev.transcript_path)) t.transcript = ev.transcript_path;
    const k = ev.hook_event_name;
    // The turn moved on (it ended, failed, was stopped, or a new prompt went in): a permission request held from before that is no longer what Claude Code waits on (permPoll hands it back).
    if (TURN_MOVES.has(k)) { const at = Number(ev.t) || Date.now(); t.permMarkAt = Math.max(t.permMarkAt || 0, at); if (k === "Abort") stoppedAsk(t, at); else if (t.chromeAsk && at >= t.chromeAsk.since) { if (k === "UserPromptSubmit") promptAsk(t); else dropMainAsk(t); } }
    if (k === "Abort" || k === "StopFailure" || (k === "SessionStart" && (ev.source === "clear" || (ev.source === "resume" && other)))) forgetTaken(t);
    if (k === "Abort") { if (t.status === "busy") { t.status = "idle"; t.idleSince = Date.now(); } t.needsInput = null; }
    else if (k === "PermissionResolved") { if (t.needsInput && !/^screen_/.test(String(t.needsInput.type))) t.needsInput = null; }
    else if (k === "ModelChange" || k === "ModeChange") { /* read from the events file by the bridge */ }
    else if (k === "SessionStart") { t.sessionStarted = true; t.idleSince = Date.now(); if (t.status === "starting") { t.status = "idle"; state(t); } }
    else if (k === "UserPromptSubmit") { t.status = "busy"; t.needsInput = null; t.promptId = ev.prompt_id || null; t.lastPrompt = String(ev.prompt || "").slice(0, 2000); promptTaken(t, ev.prompt, ev.t); if (t.firstNote && !t.firstNote.text) t.firstNote = null; t.turnStart = ev.t || Date.now(); if (t.resumeNote) { settleNote(t); persist(); } }
    else if (k === "PromptText") promptTaken(t, ev.prompt, ev.t);      // Codex: the text of the prompt the turn began with
    else if (k === "Stop") {
      t.status = "idle"; t.idleSince = Date.now(); t.needsInput = null; t.needsLogin = false; t.turns++; t.lastText = typeof ev.last_assistant_message === "string" ? ev.last_assistant_message : t.lastText; touch(t);
    }
    else if (k === "StopFailure") {
      t.status = "idle"; t.idleSince = Date.now(); t.needsInput = null; const msg = failureMessage(ev), kind = failureKind(ev); t.lastError = msg.slice(0, 500);      // the turn ended here too (idle closing and recycling count from it)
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
  // What an adapter read off the screen (agents/*.ts): it says so here, and this file changes the record.
  /** The CLI's own screen shows it is at its prompt: Copilot and Codex have no SessionStart before the first message. */
  function screenReady(t: Term): void { t.sessionStarted = true; t.idleSince = Date.now(); if (t.status === "starting") { t.status = "idle"; state(t); } }
  /** The screen says the CLI is signed out (on), or no longer. unstarted: the sign-in screen came after the session was thought to have started (Codex draws its
   *  footer under a splash first), so the terminal is starting again. */
  function signedOut(t: Term, on: boolean, { unstarted = false }: { unstarted?: boolean } = {}): void {
    if (on === t.needsLogin) return;
    t.needsLogin = on; if (unstarted) { t.sessionStarted = false; if (t.status === "idle") t.status = "starting"; }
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
    let r = t.perm.poll(o);
    if (r && !r.agent && (Number(r.at) || 0) <= (t.permMarkAt || 0)) { settleHeld(t, r); r = null; }      // asked before the turn moved on: answered in the terminal, or the turn is over
    if (r && r.tool === ASKED_TOOL && t.chromeAsk?.rid !== r.rid) {
      const since = Number(r.at) || Date.now();
      t.chromeAsk = { rid: r.rid, at: since <= (t.stoppedAt || 0) ? 0 : Date.now(), since, agent: r.agent || "" };      // (asked before a Stop that was read first)
    }
    const next = !!(r && t.permReq && t.permReq.rid !== r.rid);      // another request took its place: a new prompt, with its own time
    if (next) keepAsk(t, t.permReq!.rid);      // the one before went with no answer from here
    if (r && (!t.permReq || next || !t.needsInput)) {      // (!needsInput: a keystroke in the raw tab cleared it, but nothing is on that screen to answer: the hook is still holding)
      t.permReq = t.permReq && t.permReq.rid === r.rid ? Object.assign(t.permReq, r) : r;      // (same request: keep what the screen watch has learned about it)
      if (next || !t.needsInput || !t.needsInput.hook) { t.needsInput = { type: "permission_hook", hook: true, message: "Allow " + (r.tool || "this tool") + (r.label ? ": " + r.label : "") + "?", at: r.at }; state(t); }
    } else if (!r && t.permReq) {
      keepAsk(t, t.permReq.rid);      // its hook is gone with no answer from here (it gave up, or Esc: the turn's own events clear the note then)
      t.permReq = null; if (t.needsInput && t.needsInput.hook) { t.needsInput = null; state(t); }
    }
    // Claude Code shows its own dialog beside the hook, and an answer given THERE (the raw Terminal tab) does not stop the hook. A read that misses the dialog proves
    // nothing (a resize, a redraw, a tab switch): only a screen that clearly shows something else does, the input box or the working line, or another prompt's
    // dialog, and only after this one was seen. Then the hook is handed back; should the dialog still be there, the card comes back from the screen.
    const p = t.permReq;
    if (p && t.screen) {
      let is: "shown" | "over" | "unknown" = "unknown";
      try {
        const r = READING.readingOf(t.screen.lines());      // an unchanged screen is the same reading (v2/screen-reading.js): nothing is read again
        if (r) is = r.live ? (r.matchRequest(p) !== "no" ? "shown" : "over") : r.movedOn ? "over" : "unknown";
      } catch { /* no rows: unknown */ }
      if (is === "shown") p.seen = true;
      if (is !== "over" || !p.seen) p.gone = 0;
      else if (!p.gone) p.gone = Date.now();
      else if (Date.now() - p.gone >= OVER_MS) { t.perm.answer(p.rid, { behavior: "defer" }); dropAsk(t, p.rid); t.permReq = null; t.needsInput = null; state(t); }
    }
  }
  // A held request that is over (the turn moved on, or the transcript went past it): hand the hook back (it prints nothing, so if Claude Code were somehow still waiting
  // its own dialog shows) and drop the card. A request from a subagent (agent set) is left alone: the main thread goes on while a background agent waits.
  function settleHeld(t: Term, r: PermReq): void {
    try { t.perm!.answer(r.rid, { behavior: "defer" }); } catch { /* the hook is gone */ }
    dropAsk(t, r.rid);
    if (t.permReq && t.permReq.rid === r.rid) t.permReq = null;
    if (t.needsInput && t.needsInput.hook) { t.needsInput = null; state(t); }
  }
  /** The chat's transcript has an entry newer than `at` (an assistant message, a prompt, the end of a turn): whatever "needs you" flag a hook raised before that is over.
   *  The screen's own flags are the screen's to clear (v2/screen-needs.js). true when something was cleared. */
  function settleNeeds(id: unknown, at: number): boolean {
    const t = get(id); if (!t || !(at > 0)) return false;
    const p = t.permReq;
    if (p && !p.agent && (Number(p.at) || 0) < at) { settleHeld(t, p); return true; }
    if (!p && t.needsInput && !t.needsInput.hook && !/^screen_/.test(String(t.needsInput.type)) && (Number(t.needsInput.at) || 0) < at) { t.needsInput = null; state(t); return true; }
    return false;
  }
  /** The transcript says the person interrupted the turn that is still marked running: it is over. */
  function settleInterrupted(id: unknown, at: number): boolean {
    const t = get(id); if (!t || !(at > (t.turnStart || 0))) return false;
    stoppedAsk(t, at);      // (also when the Stop button's own fallback has set the chat idle already)
    if (t.status !== "busy") return false;
    forgetTaken(t); t.status = "idle"; t.idleSince = Date.now(); t.needsInput = null; state(t);
    return true;
  }
  /** Answer the held permission request: via "allow" | "always" | "deny" | "defer". false when nothing is held. */
  function answerPermission(id: unknown, { via, message }: { via?: string; message?: string } = {}): boolean {
    const t = get(id); if (!t || !t.perm || !t.permReq) return false;
    const behavior = via === "deny" ? "deny" : via === "defer" ? "defer" : via === "allow" || via === "always" ? "allow" : null; if (!behavior) return false;
    if (via === "always" && !t.permReq.canAlways) return false;
    const ok = t.perm.answer(t.permReq.rid, { behavior, message, always: via === "always" }); if (!ok) return false;
    if (via === "deny") dropAsk(t, t.permReq.rid);
    else if (via === "defer") keepAsk(t, t.permReq.rid);      // Claude Code's own dialog is still open, and the person may approve there
    else if (t.chromeAsk?.rid === t.permReq.rid) t.chromeAsk.allowed = true;
    t.permReq = null; t.needsInput = null; state(t);
    return true;
  }
  /** Who asked, when the permission hook reported a question for ASKED_TOOL in this chat lately and the transcript has not moved past it; else "". Once per question. */
  function takeAsked(id: unknown): "main" | "agent" | "" {
    const t = get(id), a = t?.chromeAsk; if (!t || !a || !a.at) return "";
    const ok = Date.now() - a.at <= ASKED_MS && !(t.transcript && movedPast(t.transcript, { since: a.since, agent: a.agent, tool: ASKED_TOOL }));
    a.at = 0; return !ok ? "" : a.agent ? "agent" : "main";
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
    forgetTaken(t);
    if (person) t.stops = (t.stops || 0) + 1;      // (input.ts: a message still being typed is not sent)
    const ts = t.turnStart; stoppedAsk(t, Date.now()); try { if (t.p) t.p.write(d.agentOf(t).interruptKey); } catch {}      // Copilot: Ctrl+C once stops a running turn (Esc does nothing there)
    if (person) { t.needsInput = null; t.interruptedAt = Date.now(); }
    const tm = setTimeout(() => {
      if (t.p && t.status === "busy" && t.turnStart === ts) { t.status = "idle"; t.idleSince = Date.now(); t.needsInput = null; state(t); }
      if (onSettled) { try { onSettled(); } catch {} }
    }, settleMs); if (tm.unref) tm.unref();
  }
  function interrupt(id: unknown, opts: { person?: boolean; settleMs?: number; onSettled?: () => void } = {}): boolean { const t = get(id); if (!t || !t.p) return false; pressEsc(t, opts); return true; }

  return { onEvent, screenReady, signedOut, syncPid, permPoll, answerPermission, permRequest, takeAsked, settleNeeds, settleInterrupted, flagNeeds, clearNeeds, setChanging, takeInterrupted, interrupt };
}
