// Typing into a terminal like a person would: a prompt as a bracketed paste then Enter once the TUI has taken it, a slash command as keystrokes, and the wait for the
// program to be at an empty prompt (getting past Claude Code's one-time folder-trust dialog on the way, with BYX_AUTO_TRUST=1).
import DIALOG from "../../v2/dialog.js";
import SP from "../../v2/startup-prompt.js";
import ST from "../../v2/screen-target.js";
import { PASTED, cleanInput, fail, nows, sleep, stripAnsi } from "./text.ts";
import { unwrapPasted } from "./transcript/claude.ts";
import type { Agent } from "./agents/types.ts";
import type { Core, Term } from "./types.ts";

export interface InputDeps {
  core: Core;
  get: (id: unknown) => Term | null;
  agentOf: (t: Term) => Agent;
  /** read what the CLI wrote (agents/*.ts poll) */
  pollEvents: (t: Term) => void;
  pasteWaitMs: number;
  pasteQuietMs: number;
  quietMs: number;
  idleGoMs: number;
  autoTrust: boolean;
  /** after Enter: how long to look for the prompt to leave the input box before Enter is pressed once more */
  enterCheckMs: number;
}

// Claude Code's input box, read off the emulator: the rows between the two lowest rules ("────", found by v2/screen-target.js), starting with its "❯" (or ">") marker.
// Returns that text with whitespace removed, or null when no such box is on the screen (another CLI, a dialog, no emulator): unknown, never "empty".
export function inputBox(rows: readonly string[] | null | undefined): string | null {
  const inner = ST.boxRows(rows as string[] | null | undefined);
  if (!inner) return null;
  if (ST.placeholderOf(inner)) return "";      // "Message @Explore…" is a placeholder (the line is aimed at a background agent), not text in the box
  return nows(inner.join("\n").replace(/^\s*[❯>]/, ""));
}
const rowsOf = (t: Term): readonly string[] | null => { try { return t.screen ? t.screen.lines() : null; } catch { return null; } };

// Claude Code's input line can be aimed at a background agent ("❯ Message @Explore…"), and then a pasted message goes to that agent, not to the main conversation.
// The way back, as a person does it (captured on Claude Code 2.1.333): Down (the footer, "enter to view tasks"), Down (the agent list, cursor on "main"), Enter.
// Never Esc (the line stays on the agent, and a second Esc stops the agent), and no Up on the input line (it opens the history): Up only moves the list's cursor.
const DOWN = "\x1b[B", UP = "\x1b[A";
const SWITCH_WAIT_MS = 3000, SWITCH_POLL_MS = 50, SWITCH_MAX_KEYS = 20;

const HOLD_MAX_MS = 60 * 60000;      // waitReady: the longest a queued message waits for the person to answer a question on the screen
const SIGNIN_LAG_MS = 3000;          // waitReady: how long at least the signed-out mark may outlast the first-run sign-in screen (it is read off the screen by a later poll)
const SIGNIN_LAG_MAX_MS = 10000;     // waitReady: how long at most, while the screen has not been checked again since the first-run sign-in screen went
// does the input box (inputBox) hold the pasted text: Claude Code's "[Pasted text #1 +n lines]" placeholder, or the start or the end of the text itself
const holds = (box: string | null, head: string, tail: string): boolean => !!box && (PASTED.test(box) || (!!head && box.includes(head)) || (!!tail && box.includes(tail)));

export function createInput(d: InputDeps) {
  const { get, core } = d, log = core.log;
  // Is a dialog (a permission, a question, a plan) on the screen, so that Enter would answer it? Not while the input box is there: a numbered list above it is only text.
  function dialogUp(t: Term, head = "", tail = ""): boolean {
    const rows = rowsOf(t); if (!rows) return false;
    const box = inputBox(rows);
    if (box !== null && (holds(box, head, tail) || !/^[1-9]\./.test(box))) return false;      // ("❯ 1. Yes" between two rules is the dialog's own row)
    const p = DIALOG.parseScreen(rows as string[]);
    return !!p && (p.cursor != null || d.agentOf(t).kind === "claude");
  }
  const asks = (t: Term, head: string, tail: string): boolean => !!t.needsInput || !!t.permReq || dialogUp(t, head, tail);
  const busyAsking = (t: Term) => fail(d.agentOf(t).label + " has a question open on its screen, so the message was not sent: answer it first", { code: "busy" });
  // A dialog is up: Enter is not pressed. The caller gets "busy" and keeps the message; what was typed may still be in the input box, so it is remembered and cleared
  // before anything else is typed (clearLeft).
  function holdBack(t: Term, typed: string, head: string, tail: string): never {
    t.left = { text: same(typed), lines: typed.split("\n").length, head, tail, turn: t.turnStart };
    log("terminal " + t.id + ": a question opened before Enter was pressed: not pressing it, the message is handed back");
    throw busyAsking(t);
  }
  const same = (s: string): string => nows(s).replace(/-\d{10,15}-[0-9a-f]{6}(?=\.)/g, "");      // a picture is saved again when its message is sent again: its file's time and random part do not count
  // The last look before Enter, for text Byx has typed: with a dialog up, Enter would answer it. The look and the Enter are in one tick, which leaves a dialog the program
  // has opened and Byx has not been told of yet (its bytes or its hook event are still on their way here), and one that Byx cannot read as a dialog.
  async function enterUnlessAsked(t: Term, typed: string, head: string, tail: string): Promise<void> {
    await sleep(5);      // the emulator parses what has already arrived
    if (!t.p) return;
    d.pollEvents(t);
    if (asks(t, head, tail)) holdBack(t, typed, head, tail);
    t.p.write("\r");
  }
  // Text an earlier send left in the input box (enterUnlessAsked). The person may have sent it since from the Terminal tab: then true when it is this same message
  // (it has gone, once). Else it is cleared with Ctrl+U, a line or a line break each, so the next text is not glued to it; when it does not go, nothing is typed.
  async function clearLeft(t: Term, typed: string): Promise<boolean> {
    const l = t.left; if (!l || !t.p) return false;
    d.pollEvents(t);
    if (t.turnStart !== l.turn) {      // a prompt went in since: this very text (status.ts keeps the first 2000 characters of it), or something else?
      const p = String(t.lastPrompt || ""), went = same(unwrapPasted(p).replace(/^\s*<pasted_content id="[^"]*">\n/, ""));
      if (went && (p.length >= 2000 ? l.text.startsWith(went) : went === l.text)) { t.left = null; return l.text === same(typed); }
    }
    const there = () => { const rows = rowsOf(t), box = inputBox(rows); return box !== null ? holds(box, l.head, l.tail) : !rows || holds(nows(rows.join("")), l.head, l.tail); };
    if (there()) {
      for (let i = 0; i < Math.min(400, 2 * l.lines + 2) && t.p; i++) { if (asks(t, l.head, l.tail)) throw busyAsking(t); if (inputBox(rowsOf(t)) === "") break; t.p.write("\x15"); await sleep(40); }
      for (const end = Date.now() + 1500; t.p && inputBox(rowsOf(t)) !== null && there();) {
        if (Date.now() > end) throw fail("an earlier message is still in the terminal's input box and could not be cleared, so this one was not typed: check the Terminal tab", { code: "not_ready" });
        await sleep(50);
      }
    }
    t.left = null; return false;
  }
  // Type a line into the TUI as keystrokes (not a paste), so a slash command such as /model is recognised as a command.
  async function typeLine(id: unknown, text: unknown): Promise<void> {
    const t = get(id); if (!t || !t.p) throw fail("terminal is not running");
    t.needsInput = null; t.typing = (t.typing || 0) + 1;
    try {
      const line = cleanInput(text).replace(/\n/g, " "), flat = nows(line);
      if (await clearLeft(t, line)) return;
      t.p.write(line); await sleep(500); await enterUnlessAsked(t, line, flat.slice(0, 12), flat.slice(-12));
    } finally { t.typing = Math.max(0, (t.typing || 1) - 1); }
  }

  // Type a prompt into the TUI like a person would: bracketed paste, then Enter once the TUI has taken the paste in.
  // Claude Code absorbs a paste asynchronously (a big one is shown as "[Pasted text #1 +61 lines]" a second or more later, much later on a busy host)
  // and an Enter that arrives meanwhile is swallowed, so a fixed delay (it used to be 450 ms) loses the prompt. A person presses Enter when they SEE the
  // paste, so do the same: wait until the placeholder (or the start/end of the text) is on screen and the output has gone quiet, then press Enter.
  // pasteWaitMs caps the wait (then Enter goes anyway, never re-pressed). A paste that was seen is checked after Enter (confirmEnter). Returns true when the paste was seen.
  // A dialog that opens before that Enter: see enterUnlessAsked.
  async function sendPrompt(t: Term, text: unknown): Promise<boolean> {
    if (await clearLeft(t, cleanInput(text))) return true;
    // guarded: the keyboard was, or still is, on Claude Code's agent list, where Enter picks a row: it is pressed only once the paste shows on main's input line
    const guarded = !!t.p && d.agentOf(t).kind === "claude" && await focusMain(t);
    const clean = cleanInput(text), mark = t.outTotal || 0, flat = clean.replace(/\s+/g, ""), head = flat.slice(0, 12), tail = flat.slice(-12);
    t.p!.write("\x1b[200~" + clean + "\x1b[201~");
    const started = Date.now(), end = started + d.pasteWaitMs, settleMs = Math.max(1000, 4 * d.pasteQuietMs); let seen = false, shownAt = 0, asked = 0;
    while (t.p && Date.now() < end) {
      await sleep(50);
      asked = t.sessionStarted && dialogUp(t, head, tail) ? asked + 1 : 0; if (asked >= 2) holdBack(t, clean, head, tail);      // the box is gone behind a dialog: the paste will not show
      const fresh = nows(t.buf.slice(-Math.min((t.outTotal || 0) - mark + 400, t.buf.length)));
      const onLine = () => holds(inputBox(rowsOf(t)), head, tail);
      const shown = (t.outTotal || 0) > mark && (guarded
        ? onLine() && ST.targetOfRows(rowsOf(t) as string[] | null) === "main"
        : PASTED.test(fresh) || (head && fresh.includes(head)) || (tail && fresh.includes(tail)) || onLine());
      if (shown && !shownAt) shownAt = Date.now();
      // shown and the output has gone quiet; or, on a busy Claude whose spinner never stops, shown and settled for a moment (it used to wait out the whole cap, then press blind)
      if (shown && (Date.now() - t.lastOutAt >= d.pasteQuietMs || Date.now() - shownAt >= settleMs)) { seen = true; break; }
    }
    if (!seen && t.p && guarded) {
      log("terminal " + t.id + ": paste not seen on main's input line after " + Math.round(d.pasteWaitMs / 1000) + " s and the keyboard was on the agent list: not pressing Enter");
      throw fail("Claude Code's keyboard was on its agent list and the message did not show on main's input line, so Enter was not pressed: check the Terminal tab", { code: "not_ready" });
    }
    // Not seen, and the session has not even started: the screen is a startup dialog (Claude Code's folder trust, its first-run questions), where Enter answers the
    // highlighted line, and on the trust dialog that is "No, exit". Leave it to the person (the Terminal tab) and say so; never press Enter blind there.
    if (!seen && t.p && !t.sessionStarted) {
      log("terminal " + t.id + ": paste not seen on screen after " + Math.round(d.pasteWaitMs / 1000) + " s and the session has not started (a dialog is open?): not pressing Enter");
      throw fail(d.agentOf(t).label + " is not at its prompt yet (a question or dialog is open on its screen: answer it in the Terminal tab), so the message was not sent", { code: "not_ready" });
    }
    if (t.p) log("terminal " + t.id + (seen ? ": paste on screen after " + (Date.now() - started) + " ms, pressing Enter" : ": paste not seen on screen after " + Math.round(d.pasteWaitMs / 1000) + " s, pressing Enter anyway"));
    const turn = t.turnStart;
    await enterUnlessAsked(t, clean, head, tail);
    if (t.p && seen) await confirmEnter(t, head, tail, turn);
    return seen;
  }
  // Claude Code only: if the input line is aimed at a background agent, switch it back to main before anything is pasted, one key per screen: a key goes only when two
  // reads in a row show the same screen and it has changed since the last key. Done when two reads in a row say "main". Still not main after SWITCH_WAIT_MS: refuse
  // with not_ready and paste nothing (the chat keeps the draft). Main or an unknown screen (null): nothing is written.
  // Returns true when the keyboard was, or still is, away from the input line (see sendPrompt: no blind Enter then).
  async function focusMain(t: Term): Promise<boolean> {
    const read = () => ST.readScreen(rowsOf(t) as string[] | null);
    let s = read();
    if (!s) return false;
    if (s.target === "main") return s.tasks || s.cursor !== null;
    const agent = s.target, end = Date.now() + SWITCH_WAIT_MS; let mains = 0, keys = 0, seen = "", pressedOn = "";
    log("terminal " + t.id + ": input line is on @" + agent + ", switching to main before the paste");
    while (t.p && Date.now() < end) {
      if (s && s.target === "main") {
        if (++mains >= 2) { log("terminal " + t.id + ": input line is on main again after " + keys + " keys, sending"); return true; }
        seen = "";
      } else {
        mains = 0;
        const now = s ? JSON.stringify([s.cursor, s.tasks, s.box]) : "";      // (no box: a dialog or half a redraw, nothing is pressed)
        // Enter only with the list's cursor on "main"; from another row of the list Up; from the input line or the footer Down
        if (s && now === seen && now !== pressedOn && keys < SWITCH_MAX_KEYS) { t.p.write(s.cursor === "main" ? "\r" : s.cursor ? UP : DOWN); pressedOn = now; keys++; }
        seen = now;
      }
      await sleep(SWITCH_POLL_MS);
      s = read();
    }
    log("terminal " + t.id + ": input line did not return to main within " + Math.round(SWITCH_WAIT_MS / 1000) + " s (was @" + agent + ", " + keys + " keys sent): message not sent");
    throw fail("Claude Code is typing to @" + agent + ", not main, so the message was not sent: switch back in the Terminal tab", { code: "not_ready" });
  }
  // An Enter can be swallowed (Claude Code still taking the paste in, or redrawing a busy turn on a loaded host): the prompt then sits in the input box, unsent.
  // So look: a UserPromptSubmit, or an input box that no longer holds the text (two reads in a row), means it went. If after enterCheckMs the box still holds the
  // text and nothing else is on the screen (no question, no needs-you), press Enter once more, once. With no box to read (no emulator, another CLI), nothing is re-pressed.
  async function confirmEnter(t: Term, head: string, tail: string, turn: number | undefined): Promise<void> {
    const end = Date.now() + d.enterCheckMs; let gone = 0, still = false;
    while (t.p && Date.now() < end) {
      await sleep(100);
      d.pollEvents(t);
      if (t.turnStart !== turn) return;                                   // UserPromptSubmit: Claude Code took it
      const box = inputBox(rowsOf(t));
      still = box != null && holds(box, head, tail);
      if (box != null && !still) { if (++gone >= 2) return; } else gone = 0;
    }
    if (!t.p || !still || t.needsInput) return;
    const rows = rowsOf(t); if (rows && DIALOG.parseScreen(rows)) return;      // a question took the screen meanwhile: Enter would answer it
    log("terminal " + t.id + ": the prompt is still in the input box " + d.enterCheckMs + " ms after Enter (swallowed), pressing Enter once more");
    t.p.write("\r");
  }
  // Claude Code's first-run sign-in screen ("Select login method", the link and "Paste code here") before any session: signed out, but a startup question to wait on
  function firstRunSignIn(t: Term): boolean {
    if (t.sessionStarted || d.agentOf(t).kind !== "claude") return false;
    const rows = rowsOf(t); if (!rows) return false;
    const sp = SP.startupPrompt(rows as string[]);
    return !!sp && sp.id === "login";
  }
  // What the program is waiting on the person for, or null: a needs-you flag the chat already shows, or a question of its own on the screen (Claude Code's first-run
  // screens on a fresh config: the theme, the notes, the folder trust, the Code Mode question). Byx never answers these; the person does, in the Terminal tab.
  function heldBy(t: Term): string | null {
    if (t.needsInput) return String(t.needsInput.message || t.needsInput.type || "a question");
    const rows = rowsOf(t); if (!rows) return null;
    if (t.sessionStarted && dialogUp(t)) return "a question on its screen";
    const sp = SP.startupPrompt(rows as string[], { quietMs: Date.now() - (t.lastOutAt || Date.now()), started: !!t.sessionStarted, cli: d.agentOf(t).kind });
    // once the session has started, only a live menu or prompt counts (a cursor on a numbered menu, or an interactive footer on a quiet screen), not words left on the screen
    return sp && (!t.sessionStarted || sp.id === "menu" || sp.id === "waiting") ? sp.title : null;
  }
  // Wait until the program is at an empty prompt: SessionStart seen and the screen has gone quiet. Also gets past the one-time trust dialog (BYX_AUTO_TRUST=1 only).
  // While it is held at a question (heldBy) the clock stops: the queued message waits for the person to answer it (the chat shows "needs you"), and is typed once the
  // question is gone, instead of being dropped after timeoutMs. Nothing is pressed on such a screen.
  async function waitReady(t: Term, { timeoutMs = 90000, signal, autoTrust = d.autoTrust }: { timeoutMs?: number; signal?: AbortSignal; autoTrust?: boolean } = {}): Promise<void> {
    t.waitingReady = (t.waitingReady || 0) + 1;      // (v2/screen-needs.js: a question on the screen while a message waits is shown as the startup card)
    try { await waitLoop(t, timeoutMs, signal, autoTrust); } finally { t.waitingReady = Math.max(0, (t.waitingReady || 1) - 1); }
  }
  async function waitLoop(t: Term, timeoutMs: number, signal: AbortSignal | undefined, autoTrust: boolean): Promise<void> {
    let end = Date.now() + timeoutMs, wasHeld: string | null = null, heldSince = 0, signInAt = 0, goneAt = 0; const a = d.agentOf(t);
    for (;;) {
      if (signal && signal.aborted) throw signal.reason instanceof Error ? signal.reason : fail("aborted");
      if (t.killed) throw fail("terminal is not running");      // stopped (Fleet, a restart, Byx going away) while it waited
      if (!t.p) throw fail(t.status === "stopped" ? "terminal is not running" : a.label + " exited while starting (code " + t.exitCode + ")", { code: "exited" });
      d.pollEvents(t);
      // signed out: fail now, except on Claude Code's first-run sign-in screen (a startup prompt, before any session), where the message waits like it does for
      // any other startup question and is typed once the person has signed in in the Terminal tab. Just after that screen goes (or the session starts) the mark is
      // still the old one until the poll reads the screen again. The poll's last look may have come before the emulator had parsed the new screen, and a CLI that
      // then goes quiet would not get another, so one is asked for (needsChk) when the screen goes. The message fails only once SIGNIN_LAG_MS has passed AND the
      // screen has been checked since it went, or after SIGNIN_LAG_MAX_MS whatever else. While that window is open and the mark is still up, nothing else is
      // looked at and nothing is typed (the chat may really be signed out), and the wait does not count toward timeoutMs.
      if (firstRunSignIn(t)) { signInAt = Date.now(); goneAt = 0; }
      else {
        if (signInAt && !goneAt) { goneAt = Date.now(); t.needsChk = 0; }
        if (t.needsLogin) {
          const lag = Date.now() - signInAt;      // (a chat that never showed that screen has signInAt 0: no window)
          if (lag >= SIGNIN_LAG_MAX_MS || (lag >= SIGNIN_LAG_MS && (t.needsChkAt || 0) > goneAt)) throw fail(a.notLoggedMsg(t), { code: "not_logged_in", noRetry: true });
          end = Date.now() + timeoutMs; await sleep(100); continue;
        }
      }
      const held = heldBy(t);
      if (held !== wasHeld) { log("terminal " + t.id + (held ? ": waiting for the person to answer \"" + held.slice(0, 120) + "\" in the terminal before typing the message" : ": the question is gone, carrying on")); wasHeld = held; }
      if (held) {
        if (!heldSince) heldSince = Date.now();
        if (Date.now() - heldSince > HOLD_MAX_MS) throw fail(a.label + " waited " + Math.round(HOLD_MAX_MS / 60000) + " minutes for an answer to \"" + held.slice(0, 120) + "\" in the Terminal tab, so the message was not sent", { code: "not_ready" });
        end = Date.now() + timeoutMs; if (autoTrust && a.trust) await a.trust(t, core); await sleep(100); continue;
      }
      heldSince = 0;
      // A status line that refreshes forever must not keep us waiting: after a few idle seconds, go ahead anyway.
      if (t.sessionStarted && t.status !== "busy" && (Date.now() - t.lastOutAt >= d.quietMs || Date.now() - (t.idleSince || 0) >= d.idleGoMs)) { if (t.status === "starting") t.status = "idle"; return; }
      if (autoTrust && a.trust) await a.trust(t, core);      // Claude Code's own folder dialog only; a Copilot or Codex one is left for the person (Terminal tab)
      if (Date.now() > end) throw fail(a.label + " did not become ready within " + Math.round(timeoutMs / 1000) + "s. Last screen: " + stripAnsi(t.buf.slice(-600)).replace(/\s+/g, " ").trim().slice(-300), { code: "not_ready" });
      await sleep(100);
    }
  }
  // Type a message into a terminal and press Enter without waiting for the answer (the phone "send" box).
  async function submit(id: unknown, text: unknown): Promise<void> {
    const t = get(id); if (!t || !t.p) throw fail("terminal is not running"); if (!String(text).trim()) throw fail("empty message"); if (String(text).length > 100000) throw fail("message too large");
    if (t.sessionStarted && dialogUp(t)) throw busyAsking(t);      // already up: nothing is typed into it
    t.needsInput = null; t.typing = (t.typing || 0) + 1;      // (capacity.ts: a terminal being typed into is never closed to make room)
    try { await sendPrompt(t, text); } finally { t.typing = Math.max(0, (t.typing || 1) - 1); }
  }
  return { typeLine, sendPrompt, waitReady, submit };
}
