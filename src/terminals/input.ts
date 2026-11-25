// Typing into a terminal like a person would: a prompt as a bracketed paste then Enter once the TUI has taken it, a slash command as keystrokes, and the wait for the
// program to be at an empty prompt (getting past Claude Code's one-time folder-trust dialog on the way, with BYX_AUTO_TRUST=1).
import { PASTED, cleanInput, fail, nows, sleep, stripAnsi } from "./text.ts";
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
}

export function createInput(d: InputDeps) {
  const { get, core } = d, log = core.log;
  // Type a line into the TUI as keystrokes (not a paste), so a slash command such as /model is recognised as a command.
  async function typeLine(id: unknown, text: unknown): Promise<void> { const t = get(id); if (!t || !t.p) throw fail("terminal is not running"); t.needsInput = null; t.typing = (t.typing || 0) + 1; try { t.p.write(cleanInput(text).replace(/\n/g, " ")); await sleep(500); if (t.p) t.p.write("\r"); } finally { t.typing = Math.max(0, (t.typing || 1) - 1); } }

  // Type a prompt into the TUI like a person would: bracketed paste, then Enter once the TUI has taken the paste in.
  // Claude Code absorbs a paste asynchronously (a big one is shown as "[Pasted text #1 +61 lines]" a second or more later, much later on a busy host)
  // and an Enter that arrives meanwhile is swallowed, so a fixed delay (it used to be 450 ms) loses the prompt. A person presses Enter when they SEE the
  // paste, so do the same: wait until the placeholder (or the start/end of the text) is on screen and the output has gone quiet, then press Enter.
  // pasteWaitMs caps the wait (then Enter goes anyway; nothing re-presses it). Returns true when the paste was seen.
  async function sendPrompt(t: Term, text: unknown): Promise<boolean> {
    const clean = cleanInput(text), mark = t.outTotal || 0, flat = clean.replace(/\s+/g, ""), head = flat.slice(0, 12), tail = flat.slice(-12);
    t.p!.write("\x1b[200~" + clean + "\x1b[201~");
    const started = Date.now(), end = started + d.pasteWaitMs; let seen = false;
    while (t.p && Date.now() < end) {
      await sleep(50);
      const fresh = nows(t.buf.slice(-Math.min((t.outTotal || 0) - mark + 400, t.buf.length)));
      if ((PASTED.test(fresh) || (head && fresh.includes(head)) || (tail && fresh.includes(tail))) && Date.now() - t.lastOutAt >= d.pasteQuietMs && (t.outTotal || 0) > mark) { seen = true; break; }
    }
    // Not seen, and the session has not even started: the screen is a startup dialog (Claude Code's folder trust, its first-run questions), where Enter answers the
    // highlighted line, and on the trust dialog that is "No, exit". Leave it to the person (the Terminal tab) and say so; never press Enter blind there.
    if (!seen && t.p && !t.sessionStarted) {
      log("terminal " + t.id + ": paste not seen on screen after " + Math.round(d.pasteWaitMs / 1000) + " s and the session has not started (a dialog is open?): not pressing Enter");
      throw fail(d.agentOf(t).label + " is not at its prompt yet (a question or dialog is open on its screen: answer it in the Terminal tab), so the message was not sent", { code: "not_ready" });
    }
    if (t.p) log("terminal " + t.id + (seen ? ": paste on screen after " + (Date.now() - started) + " ms, pressing Enter" : ": paste not seen on screen after " + Math.round(d.pasteWaitMs / 1000) + " s, pressing Enter anyway"));
    if (t.p) t.p.write("\r");
    return seen;
  }
  // Wait until the program is at an empty prompt: SessionStart seen and the screen has gone quiet. Also gets past the one-time trust dialog.
  async function waitReady(t: Term, { timeoutMs = 90000, signal, autoTrust = d.autoTrust }: { timeoutMs?: number; signal?: AbortSignal; autoTrust?: boolean } = {}): Promise<void> {
    const end = Date.now() + timeoutMs, a = d.agentOf(t);
    for (;;) {
      if (signal && signal.aborted) throw signal.reason instanceof Error ? signal.reason : fail("aborted");
      if (!t.p) throw fail(t.status === "stopped" ? "terminal is not running" : a.label + " exited while starting (code " + t.exitCode + ")", { code: "exited" });
      d.pollEvents(t);
      if (t.needsLogin) throw fail(a.notLoggedMsg(t), { code: "not_logged_in", noRetry: true });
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
    t.needsInput = null; t.typing = (t.typing || 0) + 1;      // (capacity.ts: a terminal being typed into is never closed to make room)
    try { await sendPrompt(t, text); } finally { t.typing = Math.max(0, (t.typing || 1) - 1); }
  }
  return { typeLine, sendPrompt, waitReady, submit };
}
