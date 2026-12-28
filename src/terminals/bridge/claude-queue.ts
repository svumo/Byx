// Claude Code's own queue of one chat, worked out from its session file lines (pure: no files, no clock of its own). A message typed while Claude works is written as
// "queue-operation" enqueue; it is taken by "remove" (mid-turn, with a queued_command attachment just before or after it) or "dequeue" (after the turn, followed by a user
// line), and "popAll" puts the queue back into the input box. Stop pressed before Claude answered a message it took mid-turn: Claude Code enqueues that one again by itself. Lines have no id, so order, then text, tells entries apart. Docs: docs/adr/0009-claude-queue.md.
import { unwrapPasted } from "../transcript/claude.ts";
import { oneWay } from "../text.ts";

/** again: Claude Code queued it a second time by itself; the chat shows it already, so it is not shown as waiting. sent: Byx typed it, no line for it yet. waiting: in Claude's queue. inbox: Claude Code put it back into its input box. returned: to become a draft again. */
export interface QueueItem { key: string; mid: string; text: string; typed: string; images: string[]; files: string[]; at: number; state: "sent" | "waiting" | "inbox" | "returned"; note: string; claimed: number; again?: boolean; /** Byx is typing it now (this run only): its Enter may not be pressed yet, so only a line with exactly its text is about it */ typing?: boolean }
export interface MirrorEntry { key: string | null; text?: string }
/** mirror: every entry of Claude's queue in order, hidden ones too (a dequeue line has neither text nor id). gone: taken by "remove" or "dequeue", whose second line is still to come.
 *  unanswered: taken mid-turn and nothing from Claude since (not kept on disk). cut: Stop was pressed and nothing from Claude since: a line with an unanswered text is Claude Code's own second enqueue.
 *  owed: messages Byx typed that no entry stands for and whose line has not come yet (this run only): that line is theirs, not a later entry's with the same words.
 *  lately: the last texts Claude took (this run only): a Stop before the answer puts them back into the input box, several at once and in any order. */
export interface QueueState { items: QueueItem[]; mirror: MirrorEntry[]; gone: string[]; unanswered: string[]; seq: number; cut?: boolean; owed?: { text: string }[]; lately?: string[] }
export interface QueueView { waiting: { key: string; text: string; images: number; files: number }[]; returned: number }

export const LOST_NOTE = "Byx cannot tell whether Claude got this message. Check the chat before you send it again.";
export const RECLAIM_MS = 30000;
/** How much is kept for one chat: entries, and characters of text (the message as written and as typed). */
export const MAX_ENTRIES = 50, MAX_CHARS = 2_000_000;
export const sizeOf = (i: { text: string; typed: string }): number => i.text.length + i.typed.length;
export const hasRoom = (q: QueueState, m: { text: string; typed: string }): boolean => q.items.length < MAX_ENTRIES && q.items.reduce((n, i) => n + sizeOf(i), sizeOf(m)) <= MAX_CHARS;
export const emptyState = (): QueueState => ({ items: [], mirror: [], gone: [], unanswered: [], seq: 0 });

// Text as it can be compared: Claude Code may turn a picture's path into "[Image #1]", wraps a paste, writes accents and joined characters its own way (oneWay), and keeps
// a "!" command without its "!" (in <bash-input> when it ran as a prompt).
export const norm = (s: string): string => oneWay(unwrapPasted(String(s || "").replace(/^\s*<bash-input>([^]*)<\/bash-input>\s*$/, "$1")).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").replace(/\[Image #\d+\]/g, "").replace(/^\[(?:image|file): [^\n]*\]$/gm, "").replace(/\s+/g, "")).replace(/^!(?=.)/, "");
const matches = (item: QueueItem, text: string): boolean => {
  const a = norm(item.typed), b = norm(text);
  return a === b || (a.length >= 12 && b.includes(a)) || (b.length >= 12 && a.includes(b));
};
const exact = (item: QueueItem, text: string): boolean => norm(item.typed) === norm(text);
/** Is this line, which says that Claude has a message, about this entry? */
const about = (item: QueueItem, text: string): boolean => (item.typing ? exact(item, text) : matches(item, text));
const linesOf = (s: string): string => "\n" + unwrapPasted(String(s || "")).split("\n").map(norm).filter(Boolean).join("\n") + "\n";
const wholeLines = (prompt: string, typed: string): boolean => linesOf(typed).length > 2 && linesOf(prompt).includes(linesOf(typed));
// As the input box shows a text (spaces gone, so picture and file lines are cut out wherever they stand).
const squash = (s: string): string => oneWay(unwrapPasted(String(s || "")).replace(/\[(?:image|file): ?[^\]\n]*\]|\[Image ?#\d+\]/g, "").replace(/\s+/g, ""));
/** Does the input box hold these entries' texts, joined in order? Short ones only when the box holds nothing else (a few letters could be part of the person's own words). */
export function inBox(box: string | null, items: readonly QueueItem[]): boolean {
  const b = squash(box || ""), all = items.map((i) => squash(i.typed)).join("");
  return !!b && !!all && (b === all || (all.length >= 12 && b.includes(all)));
}
// Not a person's message: a task notification, another agent's message, Byx's own attachment note.
const HIDDEN = (s: string): boolean => /^\s*<(?!pasted_content)[a-z][\w-]*[\s>]/.test(s) || /^\s*(?:\[Byx note\]|Another Claude session sent a message)/.test(s);

export function add(q: QueueState, m: { mid: string; text: string; typed: string; images: string[]; files: string[]; at: number }): QueueItem {
  const item: QueueItem = { key: "q" + m.at.toString(36) + "-" + ++q.seq, mid: m.mid, text: m.text, typed: m.typed, images: m.images, files: m.files, at: m.at, state: "sent", note: "", claimed: 0 };
  q.items.push(item); return item;
}

const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (b && b.type === "text" ? String(b.text || "") : "")).filter(Boolean).join("\n") : "");
const open = (i: QueueItem): boolean => i.state !== "returned" || !i.claimed;      // one a page already has is the page's
function drop(q: QueueState, item: QueueItem): void { q.items.splice(q.items.indexOf(item), 1); }
/** The texts, in the order the box shows them, when the input box holds nothing but some of these (each at most once); else null. */
export function madeOf(box: string | null, texts: readonly string[]): string[] | null {
  const b = squash(box || ""), all = [...new Set(texts)].map((t) => ({ t, s: squash(t) })).filter((x) => x.s); let steps = 0;
  const go = (at: number, left: typeof all): string[] | null => {
    if (at === b.length) return [];
    for (const x of left) { if (++steps > 2000) return null; if (b.startsWith(x.s, at)) { const rest = go(at + x.s.length, left.filter((y) => y !== x)); if (rest) return [x.t, ...rest]; } }
    return null;
  };
  return b ? go(0, all) : null;
}
const noteTaken = (q: QueueState, text: string): void => { q.lately = [...(q.lately || []), unwrapPasted(text)].slice(-12); };
/** Is this line the one an earlier message still owes? Then it is used up. An entry with a line of its own already (waiting, or back in the box) goes before it. */
function paid(q: QueueState, text: string, enqueue = false): boolean {
  const n = norm(text), i = (q.owed || []).findIndex((o) => norm(o.text) === n);
  if (i < 0 || (!enqueue && q.items.some((x) => x.state !== "sent" && open(x) && exact(x, text)))) return false;
  q.owed!.splice(i, 1); return true;
}
/** The line that says Claude has it (the attachment, or a user line marked queued): consumed by the "remove" or "dequeue" before it, else it takes the entry itself.
 *  removeToCome: the entry keeps its place in the order, by its text, for the "remove" line that follows. */
function arrived(q: QueueState, text: string, removeToCome = false): boolean {
  const n = norm(text), g = q.gone.indexOf(n); if (g >= 0) { q.gone.splice(g, 1); return true; }
  if (paid(q, text)) return true;
  const item = q.items.find((i) => open(i) && about(i, text)); if (!item) return false;
  drop(q, item); q.mirror = removeToCome ? q.mirror.map((e) => (e.key === item.key ? { key: null, text: n } : e)) : q.mirror.filter((e) => e.key !== item.key); return true;
}
function taken(q: QueueState, e: MirrorEntry): void {
  const item = e.key ? q.items.find((i) => i.key === e.key) : undefined; if (!item || !open(item)) return;
  drop(q, item); q.gone.push(norm(item.typed)); if (q.gone.length > 20) q.gone.shift();
}

/** One session file line, parsed. true: the state changed. room: may an entry the person typed in the Terminal be kept? */
export function apply(q: QueueState, j: any, room: (m: { text: string; typed: string }) => boolean = (m) => hasRoom(q, m)): boolean {
  if (!j || typeof j !== "object" || j.isSidechain) return false;
  if (j.type === "assistant") { q.unanswered = []; q.cut = false; return false; }      // Claude went on: what it took is not queued again
  if (j.type === "queue-operation") {
    const content: string | null = typeof j.content === "string" ? j.content : null;
    if (j.operation === "enqueue") {
      // A line without text is nearly always one of Claude Code's own prompts (a finished background job, a hook), and nothing says whose it is: it keeps its place in the order
      // and is never taken for a person's message. One of a person's is then known by its text, in the line that says Claude has it.
      if (content === null) { q.mirror.push({ key: null }); return true; }
      // Byx's own message first: one with an attachment note in front starts like a hidden one
      const hidden = HIDDEN(content), sent = q.items.filter((i) => i.state === "sent"), known = q.unanswered.indexOf(norm(content));
      let item = (q.cut && known >= 0) || paid(q, content, true) ? undefined : sent.find((i) => exact(i, content)) || (hidden ? undefined : sent.find((i) => matches(i, content)));
      if (!item && hidden) { q.mirror.push({ key: null, text: norm(content) }); return true; }
      const again = item ? -1 : known, typed = { text: unwrapPasted(content), typed: content };
      if (!item && norm(content) && !room(typed)) { q.mirror.push({ key: null, text: norm(content) }); return true; }      // (over the limit: it is only in Claude Code's queue, as typed there)
      if (!item && norm(content)) item = add(q, { mid: "", ...typed, images: [], files: [], at: Date.parse(j.timestamp) || 0 });
      if (item && again >= 0) { q.unanswered.splice(again, 1); item.again = true; }
      if (item) item.state = "waiting";
      q.mirror.push({ key: item ? item.key : null }); return true;
    }
    if (j.operation === "dequeue") { const e = q.mirror.shift(); if (!e) return false; taken(q, e); return true; }
    if (j.operation === "remove") {
      const n = content === null ? null : norm(content);
      const i = q.mirror.findIndex((e) => { if (n === null) return false; const item = e.key ? q.items.find((x) => x.key === e.key) : undefined; return item ? about(item, content!) : e.text === n; });
      const at = i >= 0 ? i : q.mirror.findIndex((e) => !e.key && (n === null || e.text === undefined));      // no such text: only an entry whose text is not known can be meant
      if (at < 0) return false;
      taken(q, q.mirror.splice(at, 1)[0]!); return true;
    }
    if (j.operation === "popAll") {
      for (const e of q.mirror) { const item = e.key ? q.items.find((i) => i.key === e.key) : undefined; if (item && item.state !== "returned") item.state = "inbox"; }
      q.mirror = []; return true;
    }
    return false;
  }
  if (j.type === "attachment") {
    const a = j.attachment || {};
    if (a.type !== "queued_command" || a.commandMode !== "prompt" || !a.origin || a.origin.kind !== "human") return false;
    const text = textOf(a.prompt); if (norm(text)) noteTaken(q, text); if (norm(text)) q.unanswered = [...q.unanswered, norm(text)].slice(-20);
    return arrived(q, text, true);
  }
  if (j.type !== "user" || j.isMeta || (j.origin && j.origin.kind && j.origin.kind !== "human") || j.promptSource === "system") return false;      // (a system prompt may quote a person's words)
  const text = textOf(j.message && j.message.content); if (!norm(text)) return false;
  if (!/^\[Request interrupted by user/.test(text)) noteTaken(q, text);
  if (j.promptSource === "queued") return arrived(q, text);
  if (!/^\[Request interrupted by user/.test(text)) { q.unanswered = []; q.cut = false; }      // another prompt: what was taken before it is not queued again
  if (paid(q, text)) return true;
  // typed as an ordinary prompt: the turn had ended when it arrived, or the person sent what was in the input box (several messages at once, too)
  // (an older prompt with the same words is never seen here: of a file with history only the lines written since are read, queue-store.ts)
  // what Claude Code put back into its box goes as one prompt, the texts joined: however short they are
  const back = q.items.filter((i) => (i.state === "inbox" || i.state === "returned") && open(i));
  if (back.length && back.map((i) => norm(i.typed)).join("") === norm(text)) { for (const i of back) drop(q, i); return true; }
  // a part of it, or edited: a short one counts when it stands as whole lines of the prompt
  const got = q.items.filter((i) => i.state !== "waiting" && open(i) && (about(i, text) || (i.state !== "sent" && wholeLines(text, i.typed))));
  if (!got.length) return false;
  for (const i of got[0]!.state === "sent" ? got.slice(0, 1) : got) drop(q, i);
  return true;
}

export const waiting = (q: QueueState): QueueItem[] => q.items.filter((i) => i.state === "sent" || i.state === "waiting");
export const view = (q: QueueState): QueueView => ({ waiting: waiting(q).filter((i) => !i.again).map((i) => ({ key: i.key, text: i.text, images: i.images.length, files: i.files.length })), returned: q.items.filter((i) => i.state === "returned").length });

/** What Claude has not taken goes back to the person. -> the entries that just did. */
export function returnAll(q: QueueState, note = "", only?: ReadonlySet<string>): QueueItem[] {
  const out = q.items.filter((i) => i.state !== "returned" && (!only || only.has(i.key)));
  for (const i of out) { i.state = "returned"; i.note = note; i.claimed = 0; }
  if (!only) { q.mirror = []; q.gone = []; }      // some only: the others keep their place in the order
  return out;
}

/** The returned entries one page takes now, in order, as many as its box has room for. */
export function claim(q: QueueState, now: number, room: { images: number; files: number }): QueueItem[] {
  const out: QueueItem[] = []; let images = room.images, files = room.files;
  for (const i of q.items) {
    if (i.state !== "returned" || (i.claimed && now - i.claimed < RECLAIM_MS)) continue;
    if (i.images.length > images || i.files.length > files) break;
    images -= i.images.length; files -= i.files.length; i.claimed = now; out.push(i);
  }
  return out;
}
export function confirm(q: QueueState, keys: readonly string[]): boolean {
  const had = q.items.length; q.items = q.items.filter((i) => !(i.state === "returned" && keys.includes(i.key))); return q.items.length !== had;
}
