// The operations a person does on a running chat from the page: send a message (with "Send now", which stops a turn first), attach a picture to a draft, stop a turn,
// answer a question or a permission prompt, resume and stop. Each returns the ws reply (without rid) or throws a BridgeError.
import PERM from "../../../server/terminal-perm.js";
import OPS from "../../../v2/term-ops.js";
import FA from "../../../v2/form-answer.js";
import RAW from "../../../v2/raw-dialog.js";
import { isTrustDialog, selectTrustRow } from "../trust-keys.ts";
import { LOST_NOTE } from "./claude-queue.ts";
import { notStarted } from "../input.ts";

const { answerForm, FormError } = FA, { pickOption } = RAW;
// the same words at any width: a long label wraps, and a path may break mid-word
const RAW_SAME = (a: unknown, b: unknown) => String(a).replace(/\s+/g, "") === String(b).replace(/\s+/g, "");
type Any = any;      // the bridge's records (terminals, watchers, messages) are plain objects shared with JavaScript
// slash commands a page must never type into a terminal, whatever page sent them: they sign out, exit or detach the CLI, or open a screen the chat cannot answer
// (the page refuses these and more, web/src/lib/slashData.js; this is the server's own copy so an old page cannot type them). Bare /resume is refused in opSend.
const NEVER = new Set(["login", "logout", "exit", "quit", "tui", "background", "bg", "keybindings", "delete", "user"]);

export interface OpsDeps {
  terms: Any; sn: Any; notes: Any; restarts: Any; formOpts: Any; now: () => number; sleep: (ms: number) => Promise<void>;
  interruptMs: number; forceWaitMs: number;
  bad: (msg: string, code?: string) => Error;
  need: (id: unknown, o?: { running?: boolean }) => { t: Any; w: Any };
  update: (w: Any) => void;
  serial: (id: string, fn: () => Promise<unknown>) => Promise<unknown>;
  images: { checkedImages(images: unknown): Any[]; saveImages(id: string, images: unknown, already?: Any): string[]; withImages(files: string[], text: string): string };
  files: { resolve(chat: string, ids: unknown): string[]; withFiles(files: string[], body: string): string };
  /** Claude Code's own queue (queue-store.ts) */
  queues: Any;
}

const SAME_STOP_MS = 1000;
export function createOps(d: OpsDeps) {
  const { terms, sn, notes, restarts, formOpts, now, sleep, bad, need, update, serial, images, files: attached, queues } = d;
  const held = (msg: string) => Object.assign(bad(msg, "busy"), { hold: true });      // hold: the page shows these words next to the message that waits
  const STOPPED = "Stop was pressed before this message went in, so it was not sent.";
  // Stop, for the chat's Stop and for "Send now". With messages in Claude Code's queue: what is being typed is given up, the Stop is noted on disk, and the queue is
  // taken into the input box first when the screen says how (input.ts takeQueue). What comes back is decided by evidence (terminal-bridge.js followStop), never here.
  function stopTurn(t: Any, w: Any, opts: Any): Promise<unknown> | void {
    const press = () => { terms.interrupt(t.id, opts); };
    if (!queues || w.cop) return press();
    // The same Stop from a second device: one Esc is enough. A second one would also cut off the messages Claude Code goes on with by itself after the first.
    const twice = w.stopRun || now() - (w.stopAt || -Infinity) < SAME_STOP_MS;
    terms.stopping?.(t.id);
    queues.markStop(t);
    if (twice) return w.stopRun || undefined;
    w.stopAt = now();
    const taking = queues.waiting(t.id) ? terms.takeQueue?.(t.id) : null;
    if (taking) return (w.stopRun = taking.then(press, press).finally(() => { w.stopRun = null; }));
    press();
  }
  async function opSend(m: Any) {
    const { t, w } = need(m.id, { running: true });
    if (restarts.busy(t.id)) throw bad("the terminal is changing its model or mode; try again in a moment", "busy");
    if (t.needsInput) throw bad("answer the open question first", "busy");
    const text = typeof m.text === "string" ? m.text : "";
    if (text.length > 100000) throw bad("message too large");
    const cmd = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());   // the name must end at a space or the end: "/home/me/a.log why?" is a path, not a command
    const cname = cmd ? String(cmd[1]).toLowerCase() : "", cargs = cmd ? String(cmd[2] || "").trim() : "";
    if (cmd && (NEVER.has(cname) || (cname === "resume" && !cargs))) throw bad("/" + cname + " is not sent from the chat (it signs out, exits or opens a menu the chat cannot answer); use the Terminal tab");
    if (cmd && Array.isArray(m.images) && m.images.length) throw bad("a /" + cname + " command cannot carry pictures; send them in a message of their own");
    if (cmd && Array.isArray(m.files) && m.files.length) throw bad("a /" + cname + " command cannot carry files; send them in a message of their own");
    // Claude Code only: a change that was asked for goes first, and a command does not go behind messages that wait in Claude's queue
    if (!w.cop && restarts.pending?.(t.id)) throw held("A model or mode change is waiting for Claude to finish. Your message goes in after it.");
    if (cmd && cname !== "btw" && !w.cop && queues?.waiting(t.id)) throw held("A command waits until Claude has taken the messages in its queue.");
    const fpaths = attached.resolve(t.id, m.files);                      // the chat's own uploads (bridge/files.ts): refused before anything is saved or typed
    // Held back for now (text left in the input box, a question on the screen): said before a picture is saved or a turn is stopped, as the page tries again every few seconds.
    if (!w.cop && queues && (t.interruptedAt || queues.stopOf(t))) update(w);      // a Stop put messages back into the box: known as Byx's own first (terminal-bridge.js followStop)
    const why = typeof terms.blocked === "function" ? terms.blocked(t.id) : ""; if (why) throw held(why);
    const files = images.saveImages(t.id, m.images);
    const body = images.withImages(files, attached.withFiles(fpaths, text));      // image lines, then file lines, then the text (the transcript reads them back in that order)
    if (!body) throw bad("empty message");
    w.quiet = null;                                                      // a message of the person's own: the next finished turn is theirs to hear about
    const out = notes.forSend(t, text, body);                            // what the chat is owed goes in front (v2/attach-notes.js)
    let interrupted = false, again = false, kept: string | null = null; const mid = typeof m.mid === "string" ? m.mid.slice(0, 80) : "";
    let stops = t.stops || 0;      // a Stop from here on: this message is not typed after it
    try {
      await serial(t.id, async () => {
        // The same message again (its answer got lost, or Byx restarted before it could answer): what is kept of it is never typed a second time.
        const before = queues && !w.cop && !cmd ? queues.seen(t, mid) : null;
        if (before) {
          again = true;
          if (before.state === "sent" && !(typeof terms.known === "function" && terms.known(t.id, mid))) queues.returnAll(t, LOST_NOTE, new Set([before.key]));
          return;
        }
        // force ("Send now"): the message must reach Claude now, so a turn in progress is interrupted first. One Escape, only while the terminal is working (a second Escape
        // opens Claude Code's rewind menu), inside serial() so it cannot land in the middle of another writer's paste. An open prompt was refused above: Escape would answer it with a denial.
        if (m.force === true && t.status === "busy" && !(typeof terms.known === "function" && terms.known(t.id, mid))) {      // (known: this very message is already with Claude)
          interrupted = true;
          await stopTurn(t, w, { person: true, settleMs: d.interruptMs, onSettled: () => update(w) });
          stops = t.stops || 0;
          for (const end = now() + d.forceWaitMs; t.status === "busy" && now() < end;) await sleep(40);       // Esc fires no Stop hook: terminals.js marks the turn finished after settleMs
          if (t.status === "busy") throw bad("Claude did not stop in time (a long tool may still be running); the message was not sent", "busy");
        }
        // Claude Code puts a prompt that was stopped before it answered back into the input box: submit() clears it when the box holds just that (input.ts noteRestored).
        if (OPS.modelIsFlag(t.account) && terms.takeInterrupted(t.id)) { terms.write(t.id, "\x15"); await sleep(150); }
        // sent while Claude works: it waits in Claude Code's queue, so it is saved first, and not typed when it cannot be
        if (queues && !w.cop && !cmd && (t.status === "busy" || notStarted(t) || queues.waiting(t.id)) && !(mid && typeof terms.known === "function" && terms.known(t.id, mid))) {      // (known: submit types nothing then, so nothing would ever say it was taken)
          try { kept = await queues.add(t, { mid, text, typed: out.full, images: files, files: Array.isArray(m.files) ? m.files.map(String) : [] }); }
          catch (e) { if ((e as Any)?.code === "full") throw bad(String((e as Error).message), "failed"); throw bad("Byx could not save your message, so nothing was sent.", "failed"); }
          if (kept && out.noted) queues.onReturn(kept, out.failed);
        }
        if (!w.cop && (t.stops || 0) !== stops) throw bad(STOPPED, "failed");
        await terms.submit(t.id, out.full, { mid, stops, kept: !!kept });
      });
    } catch (e) { if (kept) { queues.remove(t.id, kept, mid); queues.typed(kept); } out.failed(); if (!w.cop && (t.stops || 0) !== stops && ["busy", "stopped"].includes((e as Any)?.code)) throw bad(STOPPED, "failed"); if (e && (e as Any).code === "busy") throw (e as Any).hold ? held(String((e as Error).message)) : bad(String((e as Error).message), "busy"); throw e; }      // held back (input.ts): the page keeps the message and sends it again
    if (kept) queues.typed(kept);
    if (again) out.failed(); else out.sent();
    setImmediate(() => update(w)); return { op: "send", ...(out.noted ? { noted: true } : {}), ...(interrupted ? { interrupted: true } : {}) };
  }
  // A picture pasted into the raw Terminal tab: save it and hand back the paths. The PAGE then types "[image: <path>] " into the terminal (no Enter), so it stays a
  // draft the person sends themselves. Not a message: nothing is submitted, no change notes are delivered, and it works while a prompt is open (it is the person typing).
  function opAttachImage(m: Any) {
    const { t } = need(m.id, { running: true });
    const checked = images.checkedImages(m.images); if (!checked.length) throw bad("no image");
    return { op: "attach_image", paths: images.saveImages(t.id, null, checked) };
  }
  async function opInterrupt(m: Any) {
    const { t, w } = need(m.id, { running: true });
    if (restarts.busy(t.id)) throw bad("the terminal is changing its model or mode; try again in a moment", "busy");
    w.quiet = null;
    await stopTurn(t, w, { person: true, settleMs: d.interruptMs, onSettled: () => update(w) });          // Esc fires no Stop hook: terminals.js marks the turn finished, then we look again
    return { op: "interrupt" };
  }
  // The "form" answer: Claude's AskUserQuestion, filled in key by key (v2/form-answer.js). The questions are the server's own (the transcript's, or the one page on the
  // screen), never the page's: the page only says which options it picked.
  async function answerFormOp(t: Any, w: Any, m: Any) {
    const s = w.scr; if (s.busy) throw bad("this form is already being filled in", "busy");
    const sd = sn.page(t);
    if (!sd || sd.kind !== "question") throw bad("the question is not on the screen (answer it in the terminal)", "no_prompt");
    let questions, submit = true;
    if (m.page === true) { questions = [{ question: sd.question, multiSelect: sd.multi, options: sd.options.filter((o: Any) => !o.other && !o.chat).map((o: Any) => ({ label: o.label })) }]; submit = false; }
    else { questions = sn.questionsOf(w) || s.form; if (!questions) throw bad("Claude's questions are not known yet; answer in the Terminal tab", "no_prompt"); }
    const answers = (Array.isArray(m.answers) ? m.answers : []).slice(0, 4).map((a: Any) => ({ picks: Array.isArray(a && a.picks) ? a.picks.map(Number) : [], other: typeof (a && a.other) === "string" ? a.other : "" }));
    const io = sn.ioFor(t);
    s.busy = true; s.stall = null;
    try {
      const r = await answerForm(io, { questions, answers, submit }, formOpts); sn.answered(w, t); terms.clearNeeds(t.id);
      if (!submit) sn.arm(w);                // one page of a longer form: the review page after the last page is submitted by itself
      setImmediate(() => update(w)); return { op: "answer", submitted: r.submitted };
    } catch (e) {
      if (e instanceof FormError) { const x = e as Any; if (x.code !== "bad_answer") sn.stalled(w, t, x.message); setImmediate(() => update(w)); throw bad(x.message, x.code === "bad_answer" ? "bad_request" : "no_prompt"); }       // keys were sent and the screen did not follow: the card says so and offers the Terminal tab
      throw e;
    } finally { s.busy = false; }       // always: a failed or stalled answer must never leave the form "being filled in"
  }
  // Every answer of a numbered menu goes through v2/press.js: arrows and Enter, checked on the screen at each step. A digit is never sent: on a highlighted text field it
  // would be typed into the field. When the screen does not confirm it, nothing more is sent and the card says so and offers the Terminal tab.
  async function pressOn(t: Any, w: Any, held: Any, n: number, sig: string, o: { text?: string; esc?: boolean } = {}) {
    const r = await sn.press(w, t, held, n, sig, o);
    if (r === "ok") return;
    if (r === "busy") throw bad("this prompt is already being answered", "busy");
    setImmediate(() => update(w));
    if (r === "changed") throw bad("the question on the screen changed; look again", "no_prompt");
    const why = r === "unconfirmed" ? "the answer did not go through; answer it in the Terminal tab" : "the highlight could not be moved to that answer, so it was not pressed; answer it in the Terminal tab";
    sn.stalled(w, t, why); throw bad(why, "no_prompt");
  }
  // Deny with a note: the denial first, then the note as the person's own message once the prompt has closed (a note sent along with the denial is not taken for theirs).
  async function noteAfter(t: Any, w: Any, note: string): Promise<{ undelivered?: string }> {
    if (!(await sn.inputReady(w, t))) return { undelivered: "the terminal was not ready for the note" };
    try { await opSend({ id: t.id, text: note }); return {}; } catch (e) { return { undelivered: String((e as Error).message || e).slice(0, 200) }; }
  }
  async function planFeedbackOp(t: Any, w: Any, n: number, sig: string, note: string) {
    const text = note.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 2000);
    await pressOn(t, w, null, n, sig, { text });      // the highlight on that line is its text field
    sn.answered(w, t); terms.clearNeeds(t.id); setImmediate(() => update(w)); return { op: "answer", n, note: true };
  }
  // The folder-trust dialog, answered from the card's two buttons (a person's click is the only thing that gets here; BYX_AUTO_TRUST is the other writer of these keys, agents/claude.ts).
  // Everything is checked again at click time, before any key: the session has not started, the bridge has confirmed THIS prompt as the trust dialog, and the dialog is on the screen
  // right now (and is not the add-directory one). A stale card or a crafted message can never press Enter on another dialog.
  async function answerTrustOp(t: Any, w: Any, m: Any) {
    const answer = m.answer; if (answer !== "yes" && answer !== "no") throw bad("answer must be yes or no", "bad_request");
    const s = w.scr; if (s.busy) throw bad("the trust question is already being answered", "busy");
    if (t.sessionStarted || !t.p) throw bad("the trust question is not waiting (the chat has started)", "no_prompt");
    if (!s.st || s.st.id !== "trust") throw bad("the trust question is not on the screen (answer it in the terminal)", "no_prompt");
    if (!isTrustDialog(t)) throw bad("the trust question is no longer on the screen (answer it in the terminal)", "no_prompt");
    s.busy = true;       // set before the first await: a second click while the keys go in is refused
    try {
      const r = await selectTrustRow(t, answer, (k) => terms.write(t.id, k, { keepNeeds: true }), sleep);
      if (!r.ok) { sn.stalled(w, t, r.reason); setImmediate(() => update(w)); throw bad(r.reason, "no_prompt"); }
      sn.answered(w, t); terms.clearNeeds(t.id); setImmediate(() => update(w));
      return { op: "answer", choice: "trust", answer };
    } finally { s.busy = false; }
  }
  async function opAnswer(m: Any) {
    const { t, w } = need(m.id, { running: true });
    if (restarts.busy(t.id)) throw bad("the terminal is changing its model or mode; try again in a moment", "busy");
    if (!t.needsInput) throw bad("nothing is waiting for an answer", "no_prompt");
    const choice = String(m.choice || ""); if (!["allow_once", "allow_task", "deny", "option", "form", "trust"].includes(choice)) throw bad("choice must be allow_once, allow_task, deny, option, form or trust");
    if (choice === "form") return answerFormOp(t, w, m);
    if (choice === "trust") return answerTrustOp(t, w, m);
    if (w.scr.busy) throw bad("this prompt is already being answered", "busy");      // also for an answer that would go through the hook
    const held = typeof terms.permRequest === "function" ? terms.permRequest(t.id) : null;
    const note = typeof m.note === "string" ? m.note.slice(0, 2000) : "";
    const changed = () => { setImmediate(() => update(w)); return bad("the question on the screen changed; look again", "no_prompt"); };
    const done = async (n: number, denied: boolean) => {
      const next = typeof terms.permRequest === "function" ? terms.permRequest(t.id) : null;
      sn.answered(w, t); if (!next || (held && next.rid === held.rid)) terms.clearNeeds(t.id);      // another request is held by now: the flag is that one's
      const sent = denied && note.trim() ? await noteAfter(t, w, note) : {};
      setImmediate(() => update(w)); return { op: "answer", n, ...sent };
    };
    // An answer read off the screen (the card carries its signature) is checked first: the same prompt and the same words, else nothing is sent and the card is drawn again.
    // A page from before that sends the number alone: it is looked up in the list that page shows and then checked like any other, or refused when that list is not certain.
    let label = m.label, seenSig = m.sig;
    if (choice === "option" && label === undefined && seenSig === undefined) {
      const list = sn.listShown(w, t); if (list === null) throw changed();
      if (list) { const o = (list.options as Any[]).find((x) => x.n === (m.n | 0)); if (!o) throw bad("that option is not offered", "not_offered"); label = o.label; seenSig = list.sig; }
    }
    // From here on an answer with words or a signature counts only when both are those of a list this very prompt has now; one without either is an older page's.
    const signed = typeof seenSig === "string", hook = held ? sn.hookList(t, held) : null;
    if (!signed && label !== undefined) throw changed();
    if (held && (!signed || seenSig === hook.sig)) {                     // the hook's own list: the answer goes back through the hook, whether or not the dialog has been read since
      const opt = (hook.options as Any[]).find((o) => (choice === "option" ? o.n === (m.n | 0) : o.choice === choice));
      if (signed && choice === "option" && (!opt || opt.label !== label)) throw changed();
      if (!opt) throw bad(choice === "option" ? "that option is not offered" : "this prompt does not offer " + choice, "not_offered");
      const message = opt.via === "deny" && !(typeof terms.screenLines === "function" && terms.screenLines(t.id)) ? note.trim() : "";      // no emulator: nothing says when the note can be typed, so it goes with the denial
      if (!terms.answerPermission(t.id, { via: opt.via, ...(message ? { message } : {}) })) throw bad("that prompt is no longer waiting", "no_prompt");
      return done(opt.n, opt.via === "deny" && !message);
    }
    const p = sn.prompt(w, t, held);
    let opt: Any = null, sig = "";
    if (signed) {
      opt = p && p.sig === seenSig ? (p.options as Any[]).find((o) => (choice === "option" ? o.n === (m.n | 0) && RAW_SAME(o.label, label) : o.choice === choice)) : null;
      if (!opt) throw changed();
      sig = seenSig;
    } else {
      const dialog = sn.dialogOf(w, t), page = sn.page(t);
      if (!dialog || !page) throw bad("the question is not on the screen (answer it in the terminal)", "no_prompt");
      opt = pickOption(dialog, choice, m.n | 0); if (!opt) throw bad(choice === "option" ? "that option is not on the screen" : "this prompt does not offer " + choice, "not_offered");
      sig = sn.sigOfScreen(t);
    }
    // A plan approval's "Tell Claude what to change" line is a feedback field: the highlight goes onto it, the text is typed, Enter sends it.
    if (choice === "option" && note.trim() && /^tell \w+ what to change/i.test(opt.label) && (sn.page(t) || {}).kind === "plan") return planFeedbackOp(t, w, opt.n, sig, note);
    // Copilot: on a "No, and tell Copilot..." row Enter opens a feedback box, so a refusal is Esc. Codex: its "No, and tell Codex what to do differently" row is Esc too.
    if (w.cop && opt.choice === "deny") await pressOn(t, w, held, opt.n, sig, { esc: true });
    else await pressOn(t, w, held, opt.n, sig);
    const still = held && terms.permRequest(t.id);
    if (still && still.rid === held.rid) terms.answerPermission(t.id, { via: "defer" });      // answered in the dialog itself: its hook is released, never the next request's
    return done(opt.n, opt.choice === "deny");
  }
  // A stopped chat that was set to Auto starts in Auto: one footer read after its first ready, and the same "not available" note as a new chat when Claude Code is not in it (the mode
  // ack at the time of the change could only say "it will start in Auto"). A chat that was already running is not started again, so nothing is read.
  function opResume(m: Any) {
    const { t, w } = need(m.id), was = !!t.p;
    let got: Any; try { got = terms.resume(t.id); } catch (e) { throw bad(String((e && (e as Error).message) || e).slice(0, 300), "failed"); }
    // An ended sign-in whose account has another sign-in running: the engine starts nothing and hands back that one (one sign-in per account). Said, not acked as resumed.
    if (got && got.id && got.id !== t.id) throw bad("A sign-in for this account is already running.", "busy");
    if (!was && t.p && t.permissionMode === "auto") restarts.started(t, w, "auto");
    return { op: "resume" };
  }
  function opStop(m: Any) { const { t } = need(m.id); terms.kill(t.id); return { op: "stop" }; }
  return { opSend, opAttachImage, opInterrupt, opAnswer, opResume, opStop };
}
