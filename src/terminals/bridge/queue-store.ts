// The queues of every chat: their session files are read for queue lines (claude-queue.ts), and what waits or was returned is kept in term-queue.json, owner-only, so it
// survives a restart. Nothing here types into a terminal. The file's text never goes into a log.
// Writes are off the event loop (on Windows each one starts icacls), one at a time; changes made meanwhile go out together in the next one.
import fs from "node:fs";
import path from "node:path";
import SECURE from "../../../server/secure-file.js";
import * as Q from "./claude-queue.ts";

export const QUEUE_FILE = "term-queue.json";
const READ_MAX = 8 << 20;
const OWED_MS = 2 * 60000;        // how long a message typed without an entry here may still owe its line
const TAKEN_MS = 10 * 60000;      // how long the id of a message Claude took is remembered, so a late retry of it is not typed again
/** A Stop that is not finished: the entries waiting when it was pressed. box: the text Claude Code put back into its input box, Byx's own to clear while it is there. */
export interface Stop { keys: string[]; at: number; box?: string }
/** old: of the session file, the bytes that were there when it became this chat's. They hold another conversation's (or a copy's) lines: only those written since `from` count, and
 *  since `took` (the oldest waiting message) for a line that says Claude has one. readAt: when the file was last read. lineAt: the newest line's own time. */
interface Chat extends Q.QueueState { born: number; readAt: number; lineAt: number; old?: { upTo: number; from: number; took: number }; createdAt: number; sid: string; file: string; off: number; taken: { mid: string; at: number }[]; stop?: Stop }
/** The part of a terminal record read here. */
interface T { owed?: { text: string; at: number }[]; id: string; createdAt: number; sid?: string; transcript: string | null }

/** All chats together, in characters of text (one chat: claude-queue.ts). */
export const MAX_TOTAL = 10_000_000;
const FULL = "Too many messages are waiting in ";
const sizeOf = (file: string): number => { try { return fs.statSync(file).size; } catch { return 0; } };

export function createQueueStore({ dataDir, log = () => {}, now = Date.now }: { dataDir: string; log?: (s: string) => void; now?: () => number }) {
  const file = dataDir ? path.join(dataDir, QUEUE_FILE) : "";
  const chats = new Map<string, Chat>();
  const onReturn = new Map<string, () => void>();      // entry key -> give back the attachment note that was typed with it (this run only)
  const typing = new Set<string>();                     // entry keys being typed right now: what became of them is not known yet, so they are not returned
  try {
    const j = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    for (const [id, c] of Object.entries<any>((j && j.chats) || {})) {
      if (c && Array.isArray(c.items) && Array.isArray(c.mirror)) chats.set(id, { ...c, unanswered: [], cut: false, born: Number(c.born) || 0, readAt: Number(c.readAt) || 0, lineAt: Number(c.lineAt) || 0, mirror: c.mirror.filter(Boolean), gone: Array.isArray(c.gone) ? c.gone : [], taken: Array.isArray(c.taken) ? c.taken : [], seq: Number(c.seq) || 0, off: Number(c.off) || 0, items: c.items.filter((i: any) => i && typeof i.key === "string" && typeof i.text === "string" && typeof i.typed === "string" && ["sent", "waiting", "inbox", "returned"].includes(i.state)).map((i: any) => ({ ...i, images: Array.isArray(i.images) ? i.images : [], files: Array.isArray(i.files) ? i.files : [], claimed: 0, typing: undefined })) });
    }
  } catch { log("terminal bridge: " + QUEUE_FILE + " cannot be read; it is ignored"); }

  const recent = (c: Chat) => c.taken.filter((x) => now() - x.at < TAKEN_MS);
  async function writeNow(): Promise<void> {
    const keep = [...chats].filter(([, c]) => { c.taken = recent(c); return c.items.length || c.taken.length || c.stop; });
    if (!keep.length) { await fs.promises.unlink(file).catch((e) => { if (e.code !== "ENOENT") throw e; }); return; }
    await SECURE.writeSecretFileAsync(file, JSON.stringify({ version: 1, chats: Object.fromEntries(keep.map(([id, c]) => [id, { ...c, unanswered: undefined, owed: undefined, lately: undefined, mirror: c.mirror.map((e) => ({ key: e.key })) }])) }));
  }
  let tail: Promise<void> = Promise.resolve(), pending: Promise<void> | null = null;
  /** Resolves once the state as it is now is on disk. */
  function save(): Promise<void> {
    if (!file) return Promise.resolve();
    if (!pending) pending = tail = tail.catch(() => {}).then(() => { pending = null; return writeNow(); });
    return pending;
  }
  const trySave = (): void => { save().catch((e) => log("terminal bridge: " + String((e && e.message) || e).slice(0, 160))); };
  /** The chat's record; one of another chat that had this id is dropped. */
  function of(t: T): Chat | null {
    const c = chats.get(t.id); if (!c) return null;
    if (c.createdAt === t.createdAt) return c;
    chats.delete(t.id); trySave(); return null;
  }
  function watch(t: T): Chat {
    let c = of(t);
    if (!c) { c = { ...Q.emptyState(), born: now(), readAt: 0, lineAt: 0, createdAt: t.createdAt, sid: t.sid || "", file: t.transcript || "", off: t.transcript ? sizeOf(t.transcript) : 0, taken: [] }; chats.set(t.id, c); }
    return c;
  }
  const total = (): number => [...chats.values()].reduce((n, c) => n + c.items.reduce((k, i) => k + Q.sizeOf(i), 0), 0);
  // Another file (or the same one written anew) from its beginning: what is in it already is history, but for the lines written since the last look at the old one.
  function startOver(c: Chat, size: number, first = false): void {
    const from = first ? c.born : Math.max(c.readAt, c.lineAt + 1);
    c.old = { upTo: size, from, took: Math.min(from, ...c.items.map((i) => i.at)) }; c.off = 0;
  }
  // whole lines from where the last read stopped, never past `upTo` (what the chat's reader has, so a taken message is never gone before it is in the chat)
  function readFile(c: Chat, upTo?: number): void {
    if (!c.file) return;
    let fd = -1;
    try {
      const size = sizeOf(c.file); if (size < c.off) startOver(c, size);
      if (c.old && c.off >= c.old.upTo) delete c.old;
      const end = Math.min(size, upTo ?? size); if (end <= c.off) return;
      fd = fs.openSync(c.file, "r");
      while (c.off < end) {
        const b = Buffer.alloc(Math.min(end - c.off, READ_MAX)), n = fs.readSync(fd, b, 0, b.length, c.off), nl = b.subarray(0, n).lastIndexOf(10);
        if (nl < 0) { if (n === READ_MAX) { c.off += n; continue; } break; }
        for (const line of b.toString("utf8", 0, nl).split("\n")) {
          if (!line.includes('"queue-operation"') && !line.includes('"queued_command"') && !line.includes('"user"') && !line.includes('"assistant"')) continue;
          let j; try { j = JSON.parse(line); } catch { continue; }
          const at = Date.parse(j.timestamp) || 0;
          if (c.old && !(at >= (j.type === "queue-operation" ? c.old.from : c.old.took))) continue;
          Q.apply(c, j, (m) => Q.hasRoom(c, m) && total() + Q.sizeOf(m) <= MAX_TOTAL); if (at > c.lineAt) c.lineAt = at;
        }
        c.off += nl + 1;
      }
    } catch { /* read again next time */ } finally { if (fd >= 0) fs.closeSync(fd); }
  }
  // Saved only when a person's entry changed: what is on disk is one consistent moment, and reading on from it after a restart gives the same result.
  // (gone too: it holds the words of a message Claude took, until the line that follows)
  const printOf = (c: Chat) => c.items.map((i) => i.key + i.state).join() + "|" + c.gone.join();
  function read(t: T, upTo?: number): void {
    const c = of(t); if (!c) return;
    const before = printOf(c), had = c.items.slice();
    if (t.owed) t.owed = t.owed.filter((o) => Date.now() - o.at < OWED_MS);
    c.owed = t.owed;
    if (t.transcript && t.transcript !== c.file) { const first = !c.file; readFile(c); c.file = t.transcript; startOver(c, sizeOf(c.file), first); c.sid = t.sid || ""; c.mirror = []; }
    readFile(c, upTo); c.readAt = now();
    for (const i of had) if (i.mid && !c.items.includes(i)) c.taken.push({ mid: i.mid, at: now() });
    if (printOf(c) !== before) trySave();
  }
  /** The entries Claude has not taken and that are not being typed now. */
  const pendingOf = (c: Chat, only?: ReadonlySet<string>) => c.items.filter((i) => i.state !== "returned" && !typing.has(i.key) && (!only || only.has(i.key)));
  function returned(c: Chat, note: string, only?: ReadonlySet<string>): Q.QueueItem[] {
    const out = Q.returnAll(c, note, only || c.items.some((i) => typing.has(i.key)) ? new Set(pendingOf(c, only).map((i) => i.key)) : undefined);
    for (const i of out) { const f = onReturn.get(i.key); onReturn.delete(i.key); try { f?.(); } catch { /* the note stays told */ } }
    if (out.length) trySave();
    return out;
  }
  return {
    watch: (t: T): void => { watch(t); },
    read,
    /** On disk before anything is typed: rejects when it cannot be, and then nothing must be typed. null: this message is kept already.
     *  The entry counts as being typed until typed(key). */
    async add(t: T, m: { mid: string; text: string; typed: string; images: string[]; files: string[] }): Promise<string | null> {
      read(t);
      const c = watch(t);
      if (m.mid && c.items.some((i) => i.mid === m.mid)) return null;
      const chatFull = !Q.hasRoom(c, m);
      if (chatFull || total() + Q.sizeOf(m) > MAX_TOTAL) throw Object.assign(new Error(FULL + (chatFull ? "this chat" : "your chats") + ", so this one was not sent. Wait until Claude has taken some, then send it again."), { code: "full" });
      const item = Q.add(c, { ...m, at: now() });
      typing.add(item.key); item.typing = true;
      try { await save(); } catch (e) { typing.delete(item.key); const i = c.items.indexOf(item); if (i >= 0) c.items.splice(i, 1); throw e; }
      return item.key;
    },
    typed(key: string): void { typing.delete(key); for (const c of chats.values()) for (const i of c.items) if (i.key === key) delete i.typing; },
    onReturn(key: string, fn: () => void): void { onReturn.set(key, fn); },
    /** It was not typed after all (also when it was returned meanwhile and no page has it yet). Its id is forgotten whatever a line said meanwhile, so it is typed when it is
     *  tried again. (Did the person press Enter on it in the Terminal tab? input.ts knows that by itself, and does not type it again.) */
    remove(id: string, key: string, mid = ""): void {
      const c = chats.get(id); if (!c) return;
      if (mid) c.taken = c.taken.filter((x) => x.mid !== mid);
      const claimed = c.items.find((x) => x.key === key && (x.state === "waiting" || x.state === "inbox")); if (claimed) claimed.mid = "";      // another message with the same words is in Claude's queue: it stays shown
      const i = c.items.findIndex((x) => x.key === key && (x.state === "sent" || (x.state === "returned" && !x.claimed))); if (i < 0) return trySave();
      c.items.splice(i, 1); onReturn.delete(key); trySave();
    },
    /** What is known of the message with this id: kept here (and how far it got), taken by Claude a short while ago, or nothing. */
    seen(t: T, mid: string): { state: Q.QueueItem["state"] | "taken"; key: string } | null {
      if (!mid) return null;
      read(t);
      const c = of(t); if (!c) return null;
      const i = c.items.find((x) => x.mid === mid); if (i) return { state: i.state, key: i.key };
      return recent(c).some((x) => x.mid === mid) ? { state: "taken", key: "" } : null;
    },
    waiting: (id: string): number => { const c = chats.get(id); return c ? Q.waiting(c).length : 0; },
    open: (id: string): boolean => !!chats.get(id)?.items.some((i) => i.state !== "returned"),
    view: (t: T): Q.QueueView => { const c = of(t); return c ? Q.view(c) : { waiting: [], returned: 0 }; },
    returnAll(t: T, note = "", only?: ReadonlySet<string>): Q.QueueItem[] { const c = of(t); if (!c) return []; read(t); return returned(c, note, only); },
    pending: (t: T, keys: ReadonlySet<string>): Q.QueueItem[] => { const c = of(t); return c ? pendingOf(c, keys) : []; },
    /** Stop was pressed: kept on disk, so it is finished also after a restart. */
    markStop(t: T): void {
      const c = of(t); if (!c) return;
      c.cut = true;
      const keys = c.items.filter((i) => i.state !== "returned").map((i) => i.key); if (!keys.length) return;
      c.stop = { keys: [...(c.stop && !c.stop.box ? c.stop.keys : []), ...keys], at: now() }; trySave();
    },
    /** After a Stop: the texts the input box is made of, when they are all ones Claude had taken or that waited. */
    madeOf: (t: T, box: string | null): string[] | null => { const c = of(t); return c ? Q.madeOf(box, [...(c.lately || []), ...c.items.map((i) => i.typed)]) : null; },
    stopOf: (t: T): Stop | null => of(t)?.stop || null,
    stopBox(t: T, box: string): void { const c = of(t); if (c && c.stop) { c.stop.box = box; c.stop.at = now(); trySave(); } },
    endStop(t: T): void { const c = of(t); if (c && c.stop) { delete c.stop; trySave(); } },
    claim(t: T, room: { images: number; files: number }): Q.QueueItem[] { const c = of(t); return c ? Q.claim(c, now(), room) : []; },
    confirm(t: T, keys: readonly string[]): void { const c = of(t); if (c && Q.confirm(c, keys)) trySave(); },
    remove_chat(id: string): void { if (chats.delete(id)) trySave(); },
    forget(ids: Set<string>): void { for (const id of [...chats.keys()]) if (!ids.has(id)) this.remove_chat(id); },
    /** Every write asked for so far is done. */
    flushed: (): Promise<void> => tail.catch(() => {}),
  };
}
