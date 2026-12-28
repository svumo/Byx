// The queues of every chat: their session files are read for queue lines (claude-queue.ts), and what waits or was returned is kept in term-queue.json, owner-only, so it
// survives a restart. Nothing here types into a terminal. The file's text never goes into a log.
import fs from "node:fs";
import path from "node:path";
import SECURE from "../../../server/secure-file.js";
import * as Q from "./claude-queue.ts";

export const QUEUE_FILE = "term-queue.json";
const READ_MAX = 8 << 20;
interface Chat extends Q.QueueState { createdAt: number; sid: string; file: string; off: number }
/** The part of a terminal record read here. */
interface T { id: string; createdAt: number; sid?: string; transcript: string | null }

const sizeOf = (file: string): number => { try { return fs.statSync(file).size; } catch { return 0; } };

export function createQueueStore({ dataDir, log = () => {}, now = Date.now }: { dataDir: string; log?: (s: string) => void; now?: () => number }) {
  const file = dataDir ? path.join(dataDir, QUEUE_FILE) : "";
  const chats = new Map<string, Chat>();
  const onReturn = new Map<string, () => void>();      // entry key -> give back the attachment note that was typed with it (this run only)
  try {
    const j = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    for (const [id, c] of Object.entries<any>((j && j.chats) || {})) {
      if (c && Array.isArray(c.items) && Array.isArray(c.mirror)) chats.set(id, { ...c, gone: Array.isArray(c.gone) ? c.gone : [], seq: Number(c.seq) || 0, off: Number(c.off) || 0, items: c.items.map((i: any) => ({ ...i, claimed: 0 })) });
    }
  } catch { log("terminal bridge: " + QUEUE_FILE + " cannot be read; it is ignored"); }

  function save(): void {
    if (!file) return;
    const keep = [...chats].filter(([, c]) => c.items.length);
    if (!keep.length) { try { fs.unlinkSync(file); } catch { /* no file */ } return; }
    SECURE.writeSecretFile(file, JSON.stringify({ version: 1, chats: Object.fromEntries(keep.map(([id, c]) => [id, { ...c, mirror: c.mirror.map((e) => ({ key: e.key })) }])) }));
  }
  const trySave = (): void => { try { save(); } catch (e) { log("terminal bridge: " + String((e && (e as Error).message) || e).slice(0, 160)); } };
  /** The chat's record; one of another chat that had this id is dropped. */
  function of(t: T): Chat | null {
    const c = chats.get(t.id); if (!c) return null;
    if (c.createdAt === t.createdAt) return c;
    const had = c.items.length; chats.delete(t.id); if (had) trySave(); return null;
  }
  function watch(t: T): Chat {
    let c = of(t);
    if (!c) { c = { ...Q.emptyState(), createdAt: t.createdAt, sid: t.sid || "", file: t.transcript || "", off: t.transcript ? sizeOf(t.transcript) : 0 }; chats.set(t.id, c); }
    return c;
  }
  // whole lines from where the last read stopped, never past `upTo` (what the chat's reader has, so a taken message is never gone before it is in the chat)
  function readFile(c: Chat, upTo?: number): boolean {
    if (!c.file) return false;
    let changed = false, fd = -1;
    try {
      const size = sizeOf(c.file); if (size < c.off) c.off = 0;
      const end = Math.min(size, upTo ?? size); if (end <= c.off) return false;
      fd = fs.openSync(c.file, "r");
      while (c.off < end) {
        const b = Buffer.alloc(Math.min(end - c.off, READ_MAX)), n = fs.readSync(fd, b, 0, b.length, c.off), nl = b.subarray(0, n).lastIndexOf(10);
        if (nl < 0) { if (n === READ_MAX) { c.off += n; continue; } break; }
        for (const line of b.toString("utf8", 0, nl).split("\n")) {
          if (!line.includes('"queue-operation"') && !line.includes('"queued_command"') && !line.includes('"user"')) continue;
          let j; try { j = JSON.parse(line); } catch { continue; }
          if (Q.apply(c, j)) changed = true;
        }
        c.off += nl + 1;
      }
    } catch { /* read again next time */ } finally { if (fd >= 0) fs.closeSync(fd); }
    return changed;
  }
  function read(t: T, upTo?: number): void {
    const c = of(t); if (!c) return;
    let changed = false;
    if (t.transcript && t.transcript !== c.file) { changed = readFile(c); c.file = t.transcript; c.off = 0; c.sid = t.sid || ""; c.mirror = []; }
    if (readFile(c, upTo) || changed) trySave();
  }
  function returned(c: Chat, note: string, only?: ReadonlySet<string>): Q.QueueItem[] {
    const out = Q.returnAll(c, note, only);
    for (const i of out) { const f = onReturn.get(i.key); onReturn.delete(i.key); try { f?.(); } catch { /* the note stays told */ } }
    if (out.length) trySave();
    return out;
  }
  return {
    watch: (t: T): void => { watch(t); },
    read,
    /** Saved before anything is typed: throws when it cannot be, and then nothing must be typed. null: this message is kept already. */
    add(t: T, m: { mid: string; text: string; typed: string; images: string[]; files: string[] }): string | null {
      read(t);
      const c = watch(t);
      if (m.mid && c.items.some((i) => i.mid === m.mid && i.state !== "returned")) return null;
      const item = Q.add(c, { ...m, at: now() });
      try { save(); } catch (e) { c.items.splice(c.items.indexOf(item), 1); throw e; }
      return item.key;
    },
    onReturn(key: string, fn: () => void): void { onReturn.set(key, fn); },
    /** It was not typed after all. */
    remove(id: string, key: string): void {
      const c = chats.get(id); if (!c) return;
      const i = c.items.findIndex((x) => x.key === key && x.state === "sent"); if (i < 0) return;
      c.items.splice(i, 1); onReturn.delete(key); trySave();
    },
    waiting: (id: string): number => { const c = chats.get(id); return c ? Q.waiting(c).length : 0; },
    open: (id: string): boolean => !!chats.get(id)?.items.some((i) => i.state !== "returned"),
    view: (t: T): Q.QueueView => { const c = of(t); return c ? Q.view(c) : { waiting: [], returned: 0 }; },
    returnAll(t: T, note = "", only?: ReadonlySet<string>): Q.QueueItem[] { const c = of(t); if (!c) return []; read(t); return returned(c, note, only); },
    /** The entries Claude has not taken, by key: what a Stop made now may bring back. */
    keys: (id: string): Set<string> => new Set(chats.get(id)?.items.filter((i) => i.state !== "returned").map((i) => i.key)),
    claim(t: T, room: { images: number; files: number }): Q.QueueItem[] { const c = of(t); return c ? Q.claim(c, now(), room) : []; },
    confirm(t: T, keys: readonly string[]): void { const c = of(t); if (c && Q.confirm(c, keys)) trySave(); },
    remove_chat(id: string): void { const c = chats.get(id); if (!c) return; chats.delete(id); if (c.items.length) trySave(); },
    forget(ids: Set<string>): void { for (const id of [...chats.keys()]) if (!ids.has(id)) this.remove_chat(id); },
  };
}
