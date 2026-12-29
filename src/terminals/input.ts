// Typing into a terminal like a person would: a prompt as a bracketed paste then Enter once the TUI has taken it, a slash command as keystrokes, and the wait for the
// program to be at an empty prompt (getting past Claude Code's one-time folder-trust dialog on the way, with BYX_AUTO_TRUST=1).
import READING from "../../v2/screen-reading.js";
import MASK from "../../server/credential-mask.js";
import { PASTED, cleanInput, fail, nows, oneWay, sleep, stripAnsi } from "./text.ts";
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

// Claude Code's input box, from the reading of the screen (v2/screen-reading.js): the rows between the two lowest rules ("────"), starting with its "❯" (or ">") marker.
// Returns that text with whitespace removed, or null when no such box is on the screen (another CLI, a dialog, no emulator): unknown, never "empty".
export function inputBox(rows: readonly string[] | null | undefined): string | null {
  const r = READING.readingOf(rows), inner = r ? r.boxRows() : null;
  if (!inner) return null;
  if (r!.placeholder) return "";      // "Message @Explore…" is a placeholder (the line is aimed at a background agent), not text in the box
  return nows(inner.join("\n").replace(/^\s*[❯>]/, ""));
}
const rowsOf = (t: Term): readonly string[] | null => { try { return t.screen ? t.screen.lines() : null; } catch { return null; } };
const readOf = (t: Term) => READING.readingOf(rowsOf(t));      // the reading of the terminal's screen now (null: no emulator)
const scrolledOf = (t: Term): boolean => { const r = readOf(t); return !!(r && r.input && r.input.scrolled); };      // the input box shows the end of a text taller than itself
// The person pressed no key since Byx began to type this text (l.at: when its paste began, less the lag of a key; for a prompt that Stop put back, the Stop).
// In doubt (no such time) the text is not Byx's to clear: the message waits.
const untouched = (t: Term, l: Left): boolean => !!l.at && (t.lastInputAt || 0) < l.at;

// Claude Code's input line can be aimed at a background agent ("❯ Message @Explore…"), and then a pasted message goes to that agent, not to the main conversation.
// The way back, as a person does it (captured on Claude Code 2.1.333): Down (the footer, "enter to view tasks"), Down (the agent list, cursor on "main"), Enter.
// Never Esc (the line stays on the agent, and a second Esc stops the agent), and no Up on the input line (it opens the history): Up only moves the list's cursor.
const DOWN = "\x1b[B", UP = "\x1b[A";
const SWITCH_WAIT_MS = 3000, SWITCH_POLL_MS = 50, SWITCH_MAX_KEYS = 20;

const HOLD_MAX_MS = 60 * 60000;      // waitReady: the longest a queued message waits for the person to answer a question on the screen
const SIGNIN_LAG_MS = 3000;          // waitReady: how long at least the signed-out mark may outlast the first-run sign-in screen (it is read off the screen by a later poll)
const SIGNIN_LAG_MAX_MS = 10000;     // waitReady: how long at most, while the screen has not been checked again since the first-run sign-in screen went
const LOOK_MS = 5000;                 // how long to look for Claude Code's input box before saying it cannot be seen (half a redraw is over in a moment)
const KEY_LAG_MS = 1000;              // a key pressed this shortly before a paste may be drawn after it
const GONE_MS = 3000;                // the box is empty again after Byx's text was in it: how long to wait for the hook that says it was sent (the hook runs after the box empties)
const LATE_MS = 15000;               // the longest wait for something that may never come: a paste that was never seen (a dialog came first), or an input box that cannot be read
const START_MS = 60000;              // how late the hook that says a turn began may be
const SETTLED_KEEP_MS = 60 * 60000;  // how long what became of a held-back message is remembered for that same message when it is tried again
// does the input box hold the pasted text: Claude Code's "[Pasted text #1 +n lines]" placeholder, or the start or the end of the text itself
const holds = (box: string | null, head: string, tail: string): boolean => !!box && (PASTED.test(box) || (!!head && box.includes(head)) || (!!tail && box.includes(tail)));
const plain = (s: string): string => oneWay(nows(s));
const same = (s: string): string => plain(s).replace(/-\d{10,15}-[0-9a-f]{6}(?=\.)/g, "");      // a picture is saved again when its message is sent again: its file's time and random part do not count
const breaks = (s: string): number => (s.match(/\n/g) || []).length;      // (one at the end counts too, as in Claude Code's own number)
// Claude Code turns the path of a picture that exists into "[Image #1]" when the path has a line to itself or stands among other paths, and puts those in front of the rest
// (captured on 2.1.357: test/fixtures/v2-term/pastes.json). A path inside a sentence and the "[image: <path>]" lines of a picture sent from the chat stay as they are.
const PICTURE = /\[Image#\d+\]/gi, PICTURE_PATH = /\.(?:png|jpe?g|gif|webp)['"]?$/i, PLACEHOLDER = /^\[Pastedtext#\d+(?:\+(\d+)lines?)?\]$/i;
const count = (s: string): number => (s.match(PICTURE) || []).length;
// Is this (whitespace removed) the typed text with some of its picture paths as "[Image #n]", every other word in place?
function withPictures(shown: string, typed: string): boolean {
  let left = count(shown) - count(nows(typed)); if (left < 0 || !count(shown)) return false;
  let rest = same(shown.replace(PICTURE, "")); const m = PLACEHOLDER.exec(rest), parts = typed.split(/\n| (?=['"]?(?:[/~]|[A-Za-z]:\\))/).map((x) => same(x.replace(/\[Image #\d+\]/gi, "")));
  if (m) { const n = breaks(typed), k = +(m[1] || 0); return parts.filter((x) => PICTURE_PATH.test(x)).length >= left && k <= n && k >= n - left - 2; }      // (the lines of the paths are not counted; two more: the empty ones the hook's text has)
  for (const x of parts) { if (rest.startsWith(x)) rest = rest.slice(x.length); else if (PICTURE_PATH.test(x)) left--; else return false; }
  return !rest && left === 0;
}
// A box that holds this text and nothing else: the text, or what Claude Code shows in its place: one placeholder for a paste of that many lines ("[Pasted text #1 +29 lines]" for
// 30), "[Image #1]" for the path of a picture.
function exactly(box: string | null, typed: string): boolean {
  if (!box) return false;
  const m = PLACEHOLDER.exec(box);
  return m ? +(m[1] || 0) === breaks(typed) : same(box) === same(typed) || withPictures(box, typed);
}
const shownAs = (typed: string): string => plain(MASK.active() ? MASK.maskTerminal(typed) : typed);      // a loaded credential's value is not on the screen
type Left = NonNullable<Term["left"]>;
// (shown: what the box looked like with it; cut: Byx has begun to clear it, so the start of it is Byx's too)
// (scrolled: the text is taller than the box, whose upper rule says "↑ 8 more". Only then does the box show the end of the text, or while it is being cleared a part of it.
//  In a box that is not scrolled, the end of Byx's text alone is what the person made of it: theirs, never wiped.)
//  tail: the box is scrolled and the person pressed no key since Byx left the text (untouched): rows that are out of view cannot be read, so after a key of theirs the
//  visible end proves nothing. raw: as the screen shows it, a loaded credential's value masked.)
//  part: the box was scrolled when it looked like that (shown), so that is only the end of the text: it counts as an end does, not by itself.
const shownOf = (l: Left, tail: boolean): string => (l.part && !tail ? "" : l.shown || "");
export const isLeft = (box: string | null, l: Left, tail = false): boolean => !!box && (exactly(box, l.typed) || box === l.raw || box === shownOf(l, tail) || (tail && same(box).length >= 12 && (l.text.endsWith(same(box)) || l.raw.endsWith(box))) || (!!l.cut && (l.text.startsWith(same(box)) || l.raw.startsWith(box) || shownOf(l, tail).startsWith(box) || (tail && same(box).length >= 12 && (l.text.includes(same(box)) || l.raw.includes(box))))));
// Is what this terminal's box shows Byx's own text? A scrolled box after a key of the person's never is, whatever its visible rows say. What is left once Byx has begun to clear
// its own text (begun: in this same go) is too, in whatever form Claude Code shows it (pictures as "[Image #1]"), while no key was pressed and no Stop came since: a Stop can put
// other text in the box, the person's too.
const isOwn = (t: Term, box: string | null, l: Left, begun = false): boolean => {
  const still = untouched(t, l), scrolled = scrolledOf(t);
  return !!box && ((begun && still && !l.restored && (t.stoppedAt || 0) < l.at) || ((still || !scrolled) && isLeft(box, l, scrolled)));
};
// The same, for text that has just been typed into an empty box: a long one may be shown cut (its start or its end), but never as more than itself.
function onlyTyped(box: string | null, typed: string): boolean {
  const flat = same(typed), b = same(box || "");
  return exactly(box, typed) || (!!box && box === shownAs(typed)) || (flat.length >= 24 && !!b && b.length <= flat.length && (b.startsWith(flat.slice(0, 12)) || b.endsWith(flat.slice(-12))));
}
// Is this prompt (a hook's or a session file's) the typed text? Also with words of the person's around it, when it is long enough to be known in there.
function isPrompt(prompt: string, typed: string): boolean {
  const p = same(prompt), words = same(typed); if (p === words || withPictures(plain(prompt), typed)) return true;
  const rest = count(p) > count(words) ? same(typed.split("\n").filter((x) => !PICTURE_PATH.test(x.trim())).join("")) : words;
  return rest.length >= 12 && p.replace(PICTURE, "").includes(rest.replace(PICTURE, ""));
}
// What became of a message that was held back, kept for that very message when it is tried again (clearToType). sure: it went in; else Byx cannot tell.
function settle(t: Term, sure: boolean): void {
  const l = t.left; t.left = null; if (!l || l.restored || l.mid === null) return;
  t.settled = [...(t.settled || []).filter((x) => Date.now() - x.at < SETTLED_KEEP_MS), { mid: l.mid || "", text: l.text, sure, at: Date.now() }];
}
/** A prompt went in (status.ts, for every one of them; at: when, by the event's own clock). Was it the text Byx had left in the input box? Then the queued copy must not go again (clearToType).
 *  Codex says that a turn began first and its text in the next record: until then the left text may be the one that went. */
export function promptTaken(t: Term, prompt: unknown, at: unknown = 0): void {
  const l = t.left, text = unwrapPasted(String(prompt || "")).replace(/^\s*<pasted_content id="[^"]*">\n/, ""), p = same(text);
  if (!p) { if (l) l.seen = true; return; }
  t.lastTyped = { typed: text, text: p, raw: shownAs(text), head: nows(text).slice(0, 12), at: Number(at) || Date.now() };
  if (t.firstNote && t.firstNote.text && isPrompt(text, t.firstNote.text)) t.firstNote = null;      // (it went in after all)
  // the late word on the message before, not on the one with the same words that is still in the box
  const s = t.starting, before = !!s && Date.now() - s.at < START_MS && isPrompt(text, s.text); if (before) t.starting = null;
  if (!l) return;
  if (!before && !l.restored && isPrompt(text, l.typed)) settle(t, true);      // (the person may have written more around it: it still went)
  else l.prompted = true;
}

// Codex and Copilot: is Byx's left text in their input line (the lowest "›" and the rows right under it; a long paste shows as "[Pasted ...]")? The chat above may hold the same words, the footer a part.
function lineHolds(rows: readonly string[], l: Left): boolean {
  const at = (re: RegExp) => rows.findLastIndex((r) => re.test(r)), i = at(/^\s*[│┃]?\s*[›❯](?:\s|$)/), from = i >= 0 ? i : at(/^\s*[│┃]?\s*>(?:\s|$)/);
  const under = rows.slice(from + 1), end = under.findIndex((r) => !nows(r).replace(/[│┃╰╯─━]/g, ""));
  const line = plain([from < 0 ? "" : rows[from]!, ...(end < 0 ? under : under.slice(0, end))].join("").replace(/^\s*[│┃]?\s*[›❯>]/, ""));
  return /^\[Pasted/i.test(line) || (l.raw.length < 12 ? line === l.raw : line.includes(l.head));
}

/** The turn was cut off, or what the tool was given is gone (Stop, Esc in the Terminal tab, a failed turn, /clear, the CLI started again): a message that went in before may never be
 *  answered. The same message sent again after that is meant, so it is typed: rather twice than taken for done and lost.
 *  settled stays: a held-back message the person sent by hand still has its copy in the page's queue, which goes again by itself. */
export function forgetTaken(t: Term): void {
  t.cuts = (t.cuts || 0) + 1; t.took = [];
}

/** A message went into an idle chat and Claude Code has not said yet that its turn began (its hook can be many seconds late on a busy machine): another message now lands in its queue. */
export const notStarted = (t: Pick<Term, "sentAt" | "turnStart">, now = Date.now()): boolean => !!t.sentAt && (t.turnStart || 0) < t.sentAt && now - t.sentAt < START_MS;

export function createInput(d: InputDeps) {
  const { get, core } = d, log = core.log;
  const readsBox = (t: Term): boolean => d.agentOf(t).readsBox;      // Claude Code: its input box is read off the screen (agents/types.ts)
  // What is typed in Claude Code's input box, whitespace removed ("" when empty), or null when there is no box to read. Its grey words (a suggested prompt, "Press up to edit
  // queued messages") are drawn dim and are not typed text: see typedLines() in v2/screen.js.
  function boxOf(t: Term): string | null {
    const rows = rowsOf(t); if (!rows) return null;
    const text = inputBox(rows); if (!text) return text;
    let typed: readonly string[] | null = null; try { typed = t.screen && t.screen.typedLines ? t.screen.typedLines() : null; } catch { /* read as plain text */ }
    return plain(typed ? (text[0] === "!" ? "!" : "") + (READING.readingOf(rows)!.boxRows(typed) || []).join("\n") : text);      // ("!": the marker of a shell command)
  }
  // Is a dialog (a permission, a question, a plan) on the screen, so that Enter would answer it? typed: what Byx has just typed, which may look like a menu itself.
  function dialogUp(t: Term, typed = ""): boolean {
    const r = readOf(t); if (!r) return false;
    const rows: readonly string[] = r.rows;
    if (readsBox(t)) {
      const box = boxOf(t);
      if (box !== null && ((typed && onlyTyped(box, typed)) || !/^[1-9]\./.test(box))) return false;      // ("❯ 1. Yes" between two rules is the dialog's own row)
      return !!r.dialog;
    }
    // Codex and Copilot: their input box is not read. A menu with their input line ("› ...") under it is only text in the chat.
    const p = r.dialog; if (!p) return false;
    const mark = rows.findLastIndex((r) => /^\s*[│┃]?\s*[›❯>](?:\s|$)/.test(r)), option = rows.findLastIndex((r) => /^\s*[│┃]?\s*(?:[›❯>]\s*)?[1-9]\.\s/.test(r));
    if (mark > option) return false;
    const mine = nows(typed); return !(mine && p.options && p.options.every((o: { label: string }) => mine.includes(nows(o.label))));
  }
  const asks = (t: Term, typed = ""): boolean => !!t.needsInput || !!t.permReq || dialogUp(t, typed);
  const busy = (msg: string) => Object.assign(fail(msg, { code: "busy" }), { hold: true });      // hold: the words are for the person, next to the message that waits (termQueue.js)
  const QUESTION = "There is a question open in the Terminal tab: answer it first.";
  const UNSEEN = "Byx cannot see the input box in the Terminal tab right now, so nothing was sent.";
  const DRAFT = "There is unsent text in the input box in the Terminal tab: send it or delete it there.";
  const WAITING = "Byx's own text is still in the input box in the Terminal tab: send it or delete it there.";
  const NO_BOX = "Byx could not find the input box in the Terminal tab, so the message was not sent: close what is open there, then try again.";
  const UNSURE = "This message may already have been sent from the Terminal tab: check the chat before you send it again.";
  const giveUpMs = Math.min(LATE_MS, d.pasteWaitMs);
  const LATE = "Byx is checking that the text it typed before does not still arrive in the Terminal tab.";

  /** Why nothing may be typed into this terminal now, or "". Only looks. */
  function whyNot(t: Term): string {
    if (asks(t)) { t.unseenAt = 0; return QUESTION; }
    const rows = rowsOf(t), l = t.left;
    if (!rows) { settle(t, false); return ""; }      // no emulator: nothing can be read, only the flags above count
    if (readsBox(t)) {
      const box = boxOf(t);
      if (box === null) { t.unseenAt ||= Date.now(); return UNSEEN; }
      t.unseenAt = 0;
      if (box) {
        // A paste given up on that came after all: Byx's own text, whatever has gone since. It is cleared like text that Esc put back.
        if (!l && t.late && isOwn(t, box, t.late)) { t.left = { ...t.late, seen: true, restored: true }; t.late = null; return ""; }
        if (!l || !isOwn(t, box, l)) { if (l) l.emptyAt = 0; return DRAFT; }
        l.seen = true; l.prompted = false; l.emptyAt = 0; return "";      // Byx's own: cleared before anything is typed (clearToType)
      }
    } else if (l && !l.prompted && lineHolds(rows, l)) { l.seen = true; l.emptyAt = 0; return WAITING; }
    else if (!l && t.late && lineHolds(rows, t.late)) return WAITING;
    // Byx's text is not in the input line. Another prompt took its place, or it never arrived: it may be typed again. It was there and nothing says where it went: Byx cannot tell.
    if (!l || l.restored || l.prompted) { t.left = null; return ""; }
    l.emptyAt ||= Date.now();
    if (Date.now() - l.emptyAt < (l.seen ? GONE_MS : giveUpMs)) return LATE;
    if (l.seen) settle(t, false); else { t.late = l; t.left = null; }
    return "";
  }
  // The prompt that Esc stopped before it was answered is put back into Claude Code's input box: Byx may clear exactly that text, like its own.
  function noteRestored(t: Term): void {
    if (!t.interruptedAt || !readsBox(t)) return;
    const at = t.interruptedAt; t.interruptedAt = 0; if (!t.left && t.lastTyped) t.left = { ...t.lastTyped, seen: true, at, restored: true };      // (at: the Stop, not this look: a key since then is the person's)
  }
  /** Stop put messages from Claude Code's queue back into its input box (bridge): that text, joined, is Byx's own to clear before the next send. */
  function restored(id: unknown, typed: string): void {
    const t = get(id); if (!t || !t.p || !readsBox(t)) return;
    t.left = { ...leftOf(cleanInput(typed), true, null, Date.now()), restored: true };      // (interruptedAt stays up until the person's next message: no note is typed in after a Stop)
  }
  /** What is typed in the input box (spaces gone, "" when empty), or null when there is no box to read. */
  function boxText(id: unknown): string | null { const t = get(id); return t && t.p && readsBox(t) ? boxOf(t) : null; }
  /** A Stop begins: what is being typed for a message must not be sent any more. */
  function stopping(id: unknown): void { const t = get(id); if (t) t.stops = (t.stops || 0) + 1; }
  /** Before a Stop's Esc: Claude Code's queue is taken back into its input box with Up, only while the box is empty and itself says "Press up to edit queued messages", so
   *  that the queue cannot go on by itself once the turn is cut. null: there is nothing to take, the Esc goes at once. Takes under a second. */
  const UP_AGAIN_MS = 2000;      // a second Stop before the screen shows what the first one did: Up again would bring an older prompt into the box
  function takeQueue(id: unknown): Promise<void> | null {
    const t = get(id); if (!t || !t.p || !readsBox(t)) return null;
    const hint = () => /pressuptoeditqueued/i.test(nows((readOf(t)?.boxRows() || []).join("")));      // the box's own words: the chat above may quote them
    if (Date.now() - (t.upAt || 0) < UP_AGAIN_MS || (!t.typing && !hint())) return null;
    return (async () => {
      for (let i = 0; i < 12 && t.typing && t.p; i++) await sleep(50);      // a message being typed is given up first (cutOff)
      if (!t.p || asks(t) || !hint() || boxOf(t) !== "") return;
      t.upAt = Date.now(); t.p.write(UP);
      for (let i = 0; i < 6 && t.p && boxOf(t) === ""; i++) await sleep(50);
    })();
  }
  /** Before anything is saved or stopped for a message (bridge/ops.ts): why it would be held back now, or "". */
  function blocked(id: unknown): string { const t = get(id); if (!t || !t.p) return ""; d.pollEvents(t); const { interruptedAt, left } = t; noteRestored(t); const why = whyNot(t); if (interruptedAt) { t.interruptedAt = interruptedAt; t.left = left; } return why === UNSEEN ? "" : why; }      // (UNSEEN: the send itself looks for longer)

  // Before typing: only into an input box that is empty for sure. Text Byx itself left there is cleared first; anything else in it is the person's and stays. Throws "busy"
  // (nothing typed, the message stays queued) when that is not so. true: this very message was left in the box and the person has sent it since, so it must not go again.
  // mid: the message's own id, the same each time it is tried ("": the caller has none, null: a command, which may go twice). The same words in another message are another message.
  async function clearToType(t: Term, typed: string, mid: string | null): Promise<boolean> {
    d.pollEvents(t); noteRestored(t);
    const wentIn = (): boolean => {
      const list = t.settled || [], i = mid === null ? -1 : list.findIndex((x) => (mid ? x.mid === mid : !x.mid && x.text === same(typed))); if (i < 0) return false;
      const [x] = list.splice(i, 1); if (mid && x!.sure) return true;
      throw fail(UNSURE, { code: "unsure" });      // (once: tried again after that, it is typed)
    };
    if (wentIn()) return true;
    let why = whyNot(t);
    for (const end = Date.now() + LOOK_MS; why === UNSEEN && t.p && Date.now() < end; why = whyNot(t)) { await sleep(50); d.pollEvents(t); }
    if (why === UNSEEN && Date.now() - (t.unseenAt || 0) >= giveUpMs) { t.unseenAt = 0; throw fail(NO_BOX, { code: "unseen" }); }      // not forever: the person is told, and tries again
    if (why) throw busy(why);
    if (wentIn()) return true;
    const l = t.left; if (!l || !readsBox(t) || !rowsOf(t)) return false;
    await clearOwn(t, l); return wentIn();      // (the person's Enter may have emptied the box, not Ctrl+U)
  }
  async function clearOwn(t: Term, l: Left): Promise<void> {
    // Ctrl+U takes a row or a line break each time. Pressed only while the box still holds the start of Byx's own text: one key, then a look.
    for (let i = 0; i < 400 && t.p; i++) {
      const box = boxOf(t);
      if (box === "") { await emptied(t, l); return; }
      if (asks(t)) throw busy(QUESTION);
      if (box === null || !isOwn(t, box, l, i > 0)) throw busy(box === null ? UNSEEN : DRAFT);
      const was = rowsOf(t); if (!l.cut) { l.shown = box; l.part = scrolledOf(t); } l.cut = true; t.p.write("\x15");
      for (let k = 0; k < 10 && t.p && rowsOf(t) === was; k++) await sleep(30);
      if (rowsOf(t) === was && i > 5) break;
    }
    throw busy(WAITING);
  }
  // The box is empty again. A key of the person's a moment ago may have been an Enter that was not drawn yet: then the box emptied because the text was sent, and the hook
  // that says so is still on its way. Waited for until GONE_MS after that key. Not for text a Stop put back, or a command: what became of those is not remembered.
  async function emptied(t: Term, l: Left): Promise<void> {
    const end = (t.lastInputAt || 0) + GONE_MS, stops = t.stops || 0;
    if (t.left !== l) return;
    if (l.restored || l.mid === null || Date.now() >= end) { t.left = null; return; }
    for (;;) {
      await sleep(50); d.pollEvents(t);
      if (t.left !== l || !t.p) return;      // (promptTaken settled it, or the program ended: the caller says so)
      if ((t.stops || 0) !== stops) throw fail(STOPPED, { code: "stopped" });
      if (asks(t)) throw busy(QUESTION);
      const box = boxOf(t);
      if (box) throw busy(DRAFT);
      if (Date.now() < end) continue;
      if (box === null) throw busy(UNSEEN);
      t.left = null; return;
    }
  }
  const STOPPED = "Stop was pressed before this message went in, so it was not sent.";
  const wasStopped = (t: Term, stops: number | undefined): boolean => stops !== undefined && readsBox(t) && (t.stops || 0) !== stops;      // (Claude Code only: the others' input is not read, so nothing could be taken out of it)
  // A Stop while a message is being typed: Enter is not pressed, and what was pasted is taken out of the box again, so the message is only where the page has it.
  async function cutOff(t: Term, typed: string, at: number): Promise<never> {
    const l = { ...leftOf(typed, true, null, at), restored: true };
    t.left = l;
    for (let i = 0; i < 12 && t.p && boxOf(t) === ""; i++) await sleep(50);      // the paste may not be drawn yet
    if (t.p && boxOf(t) === "") t.late = l;      // it may still arrive: known as Byx's own then
    else if (t.p) { try { await clearOwn(t, l); } catch { /* cleared before the next message */ } }
    log("terminal " + t.id + ": Stop was pressed, so Enter was not pressed");
    throw fail(STOPPED, { code: "stopped" });
  }
  // (at: when Byx began to type it, less KEY_LAG_MS; 0: not known)
  const leftOf = (typed: string, seen: boolean, mid: string | null, at = 0): Left => ({ mid, typed, text: same(typed), raw: shownAs(typed), head: shownAs(typed).slice(0, 12), seen, at });
  // Enter is not pressed. The caller gets "busy" and keeps the message; what was typed may still be in the input box or arrive there late, so it is remembered.
  function holdBack(t: Term, typed: string, mid: string | null, seen: boolean, why: string, shown = "", at = 0, part = false): never {
    t.left = { ...leftOf(typed, seen && readsBox(t), mid, at), shown, part };      // (Codex and Copilot: what was seen are words in the output, the chat may show them too; lineHolds looks once the question is gone)
    log("terminal " + t.id + ": Enter not pressed, the message is handed back: " + why);
    throw busy(why);
  }
  const gone = (t: Term) => fail(d.agentOf(t).label + " stopped before the message was sent", { code: "exited" });
  // The last look before Enter: no question, and (Claude Code) an input box that holds what Byx typed and nothing else. The look and the Enter are in one tick. What is left: a
  // dialog the program has opened and Byx has not been told of yet (its bytes or its hook event are still on their way here), and one that Byx cannot read as a dialog in Codex or Copilot.
  async function enter(t: Term, typed: string, mid: string | null, seen: boolean, shown = "", at = 0, part = false, stops?: number): Promise<void> {
    for (const end = Date.now() + LOOK_MS; ;) {
      await sleep(5);      // the emulator parses what has already arrived
      if (!t.p) throw gone(t);
      d.pollEvents(t);
      if (wasStopped(t, stops)) await cutOff(t, typed, at);
      if (asks(t, typed)) holdBack(t, typed, mid, seen, QUESTION, shown, at, part);
      if (!readsBox(t) || !rowsOf(t)) break;
      const box = boxOf(t); if (onlyTyped(box, typed) || (shown && box === shown)) break;
      if (Date.now() > end) holdBack(t, typed, mid, seen, box ? DRAFT : UNSEEN, shown, at, part);
      await sleep(45);
    }
    t.p.write("\r");
  }
  // Type a line into the TUI as keystrokes (not a paste), so a slash command such as /model is recognised as a command.
  async function typeLine(id: unknown, text: unknown): Promise<void> {
    const t = get(id); if (!t || !t.p) throw fail("terminal is not running");
    t.typing = (t.typing || 0) + 1;
    try {
      const line = cleanInput(text).replace(/\n/g, " ");
      if (await clearToType(t, line, null)) return;
      if (!t.p) throw gone(t);
      const from = Date.now() - KEY_LAG_MS; t.p.write(line); await sleep(500); await enter(t, line, null, false, "", from);
    } finally { t.typing = Math.max(0, (t.typing || 1) - 1); }
  }

  // Type a prompt into the TUI like a person would: bracketed paste, then Enter once the TUI has taken the paste in.
  // Claude Code absorbs a paste asynchronously (a big one is shown as "[Pasted text #1 +61 lines]" a second or more later, much later on a busy host)
  // and an Enter that arrives meanwhile is swallowed, so a fixed delay (it used to be 450 ms) loses the prompt. A person presses Enter when they SEE the
  // paste, so do the same: wait until the placeholder (or the start/end of the text) is on screen and the output has gone quiet, then press Enter.
  // pasteWaitMs caps the wait. Claude Code: no Enter then (it is handed back as "busy"); Codex and Copilot, whose box is not read: Enter goes anyway, never re-pressed.
  // A paste that was seen is checked after Enter (confirmEnter). Returns true when the paste was seen.
  // pasting: called right before the paste is written, so not when the message is found to have gone in already.
  async function sendPrompt(t: Term, text: unknown, mid = "", stops = t.stops || 0, pasting?: () => void): Promise<boolean> {
    if (wasStopped(t, stops)) throw fail(STOPPED, { code: "stopped" });
    if (await clearToType(t, cleanInput(text), mid)) return true;
    // guarded: the keyboard was, or still is, on Claude Code's agent list, where Enter picks a row: it is pressed only once the paste shows on main's input line
    const guarded = !!t.p && readsBox(t) && await focusMain(t);
    if (!t.p) throw gone(t);
    if (asks(t)) throw busy(QUESTION);
    if (wasStopped(t, stops)) throw fail(STOPPED, { code: "stopped" });
    const clean = cleanInput(text), mark = t.outTotal || 0, flat = clean.replace(/\s+/g, ""), head = flat.slice(0, 12), tail = flat.slice(-12), reads = readsBox(t) && !!rowsOf(t);
    pasting?.();
    t.p.write("\x1b[200~" + clean + "\x1b[201~");
    const started = Date.now(), end = started + d.pasteWaitMs, settleMs = Math.max(1000, 4 * d.pasteQuietMs); let seen = false, shownAt = 0, asked = 0, was = "", wasAt = 0, part = false;
    // The box was empty before the paste. While the person has pressed no key in the Terminal tab since (or just before: it may not have been drawn yet), what is in it now is what Claude Code made of the paste, whatever it looks like.
    const from = started - KEY_LAG_MS, own = () => ((t.lastInputAt || 0) < from ? was : "");
    // The person pressed Enter on the paste in the Terminal tab while Byx was still looking for it: it went, and must not be typed again. That takes all of: a key of the
    // person's in the Terminal tab since this paste was written, a prompt with these words that went in after it was written (by the event's own time: an earlier message
    // with the same words, or its event read late, does not count), and a box that does not hold the paste (then it is still to be sent).
    const before = t.lastTyped, sentByHand = (): boolean => { const l = t.lastTyped; return !!l && l !== before && (t.lastInputAt || 0) >= started && (l.at || 0) >= started && isPrompt(l.typed, clean) && !(reads && onlyTyped(boxOf(t), clean)); };
    while (t.p && Date.now() < end) {
      await sleep(50);
      d.pollEvents(t); if (sentByHand()) { log("terminal " + t.id + ": the paste was sent from the Terminal tab"); return true; }
      if (wasStopped(t, stops)) await cutOff(t, clean, from);
      asked = asks(t, clean) ? asked + 1 : 0; if (asked >= 2) holdBack(t, clean, mid, !!shownAt, QUESTION, own(), from, part);      // the box is gone behind a dialog: the paste will not show
      const fresh = nows(t.buf.slice(-Math.min((t.outTotal || 0) - mark + 400, t.buf.length))), box = reads ? boxOf(t) : null;
      const onMain = !guarded || (readOf(t) || { target: null }).target === "main", shown = (t.outTotal || 0) > mark && (reads
        ? onlyTyped(box, clean) && onMain && (!scrolledOf(t) || (t.lastInputAt || 0) < started - KEY_LAG_MS)      // (scrolled: what the person typed just before the paste may be in the rows out of view)
        : PASTED.test(fresh) || (head && fresh.includes(head)) || (tail && fresh.includes(tail)));
      if (shown && !shownAt) shownAt = Date.now();
      if (box && box !== was) { was = box; wasAt = Date.now(); part = scrolledOf(t); }
      // It does not look like the paste and has stopped changing: a form Byx does not know, or the person typed there at the same moment.
      if (box && !shown && onMain && Date.now() - wasAt > settleMs + 1000) { if (!own()) holdBack(t, clean, mid, true, DRAFT, "", from); log("terminal " + t.id + ": the box shows the paste in a form of its own"); seen = true; break; }
      // shown and the output has gone quiet; or, on a busy Claude whose spinner never stops, shown and settled for a moment (it used to wait out the whole cap, then press blind)
      if (shown && (Date.now() - t.lastOutAt >= d.pasteQuietMs || Date.now() - shownAt >= settleMs)) { seen = true; break; }
    }
    if (!t.p) throw gone(t);
    // Not seen, and the session has not even started: the screen is a startup dialog of Codex or Copilot, where Enter answers the highlighted line. Leave it to the person.
    if (!seen && !t.sessionStarted && !reads) {
      log("terminal " + t.id + ": paste not seen on screen after " + Math.round(d.pasteWaitMs / 1000) + " s and the session has not started (a dialog is open?): not pressing Enter");
      t.left = leftOf(clean, false, mid, from);
      throw fail(d.agentOf(t).label + " is not at its prompt yet (a question or dialog is open on its screen: answer it in the Terminal tab), so the message was not sent", { code: "not_ready" });
    }
    if (!seen && reads) holdBack(t, clean, mid, false, UNSEEN, "", from);
    log("terminal " + t.id + (seen ? ": paste on screen after " + (Date.now() - started) + " ms, pressing Enter" : ": paste not seen on screen after " + Math.round(d.pasteWaitMs / 1000) + " s, pressing Enter anyway"));
    const turn = t.turnStart;
    await enter(t, clean, mid, seen, own(), from, part, stops);
    if (t.p && seen) await confirmEnter(t, clean, head, tail, turn, own(), stops);
    return seen;
  }
  // Claude Code only: if the input line is aimed at a background agent, switch it back to main before anything is pasted, one key per screen: a key goes only when two
  // reads in a row show the same screen and it has changed since the last key. Done when two reads in a row say "main". Still not main after SWITCH_WAIT_MS: refuse
  // with not_ready and paste nothing (the chat keeps the draft). Main or an unknown screen (null): nothing is written.
  // Returns true when the keyboard was, or still is, away from the input line (see sendPrompt: no blind Enter then).
  async function focusMain(t: Term): Promise<boolean> {
    const read = () => { const r = readOf(t); return r ? r.input : null; };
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
  async function confirmEnter(t: Term, typed: string, head: string, tail: string, turn: number | undefined, shown: string, stops: number): Promise<void> {
    const end = Date.now() + d.enterCheckMs; let gone = 0, still = false;
    while (t.p && Date.now() < end) {
      await sleep(100);
      d.pollEvents(t);
      if (t.turnStart !== turn) return;                                   // UserPromptSubmit: Claude Code took it
      const box = boxOf(t);
      still = box != null && (holds(box, head, tail) || onlyTyped(box, typed) || (!!shown && box === shown));
      if (box != null && !still) { if (++gone >= 2) return; } else gone = 0;
    }
    if (!t.p || !still || wasStopped(t, stops) || asks(t, typed) || !(onlyTyped(boxOf(t), typed) || (shown && boxOf(t) === shown))) return;      // a question took the screen meanwhile (Enter would answer it), or the person is typing there
    log("terminal " + t.id + ": the prompt is still in the input box " + d.enterCheckMs + " ms after Enter (swallowed), pressing Enter once more");
    t.p.write("\r");
  }
  // Claude Code's first-run sign-in screen ("Select login method", the link and "Paste code here") before any session: signed out, but a startup question to wait on
  function firstRunSignIn(t: Term): boolean {
    if (t.sessionStarted || !d.agentOf(t).signInScreen) return false;
    const r = readOf(t); if (!r) return false;
    const sp = r.startup();
    return !!sp && sp.id === "login";
  }
  // What the program is waiting on the person for, or null: a needs-you flag the chat already shows, or a question of its own on the screen (Claude Code's first-run
  // screens on a fresh config: the theme, the notes, the folder trust, the Code Mode question). Byx never answers these; the person does, in the Terminal tab.
  function heldBy(t: Term): string | null {
    if (t.needsInput) return String(t.needsInput.message || t.needsInput.type || "a question");
    const r = readOf(t); if (!r) return null;
    if (t.sessionStarted && dialogUp(t)) return "a question on its screen";
    const sp = r.startup({ quietMs: Date.now() - (t.lastOutAt || Date.now()), started: !!t.sessionStarted, cli: d.agentOf(t).kind });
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
  // mid: the message's id, the same when it is tried again after "busy" (clearToType). One that went in is not typed again (the page's answer got lost and the person pressed Retry).
  // kept: it is kept as a message for Claude Code's queue (bridge/queue-store.ts). One that is not still owes its line in the session file (owed), so that line is not taken for a later message with the same words.
  // again: this id may come back for another message (the attachment notes, which have none of their own).
  async function submit(id: unknown, text: unknown, { mid = "", again = false, stops, kept = false }: { mid?: string; again?: boolean; stops?: number; kept?: boolean } = {}): Promise<void> {
    const t = get(id); if (!t || !t.p) throw fail("terminal is not running"); if (!String(text).trim()) throw fail("empty message"); if (String(text).length > 100000) throw fail("message too large");
    t.typing = (t.typing || 0) + 1;      // (capacity.ts: a terminal being typed into is never closed to make room)
    try { if (mid && t.took && t.took.includes(mid)) return; const cuts = t.cuts, at = Date.now(), first = t.status !== "busy" && !/^\s*[\/!]/.test(String(text));      // (a /command and a "!" command start no turn that a hook tells of)
      const owes = kept || /^\s*\//.test(String(text)) ? null : { text: String(text), at };
      // t.starting: Byx typed this and its event is due. Set only at the paste: the reading before it may bring the event of an Enter pressed by hand (promptTaken).
      let pasted = false, starts: Term["starting"] = null;
      const pasting = (): void => { pasted = true; if (first && t.status !== "busy" && !notStarted(t)) t.starting = starts = { text: String(text), at: Date.now() }; };
      if (owes) t.owed = [...(t.owed || []), owes].slice(-20);
      try { await sendPrompt(t, text, mid, stops ?? (t.stops || 0), pasting); } catch (e) { if (owes) t.owed = (t.owed || []).filter((x) => x !== owes); if (starts && t.starting === starts) t.starting = null; throw e; }
      if (pasted && first && !notStarted(t)) t.sentAt = at; if (mid && !again && t.cuts === cuts) t.took = [...(t.took || []), mid].slice(-100); } finally { t.typing = Math.max(0, (t.typing || 1) - 1); }
  }
  /** Is it already known what became of this message (it went in, or Byx cannot tell)? Then nothing is stopped for it ("Send now", bridge/ops.ts): the turn that runs may be its answer. */
  function known(id: unknown, mid: string): boolean {
    const t = get(id); if (!t || !mid) return false; if (t.p) d.pollEvents(t);
    return !!(t.took && t.took.includes(mid)) || (t.settled || []).some((x) => x.mid === mid);
  }
  return { typeLine, sendPrompt, waitReady, submit, blocked, known, restored, boxText, stopping, takeQueue };
}
