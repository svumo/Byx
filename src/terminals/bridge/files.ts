// Files the person attaches to a chat message (any type: a PDF, a log, a zip, a photo the browser could not shrink). The page uploads each one first
// (POST /api/v2/term-files, http.ts), then the message names them by id; the CLI is told their paths in the prompt as "[file: <path>]" lines and reads them from disk,
// as it does the "[image: <path>]" lines of pasted pictures (images.ts).
//   where:  <dataDir>/term-files/<chat>/<ms>-<6 hex>-<safe name>      one folder per chat (t<N>); "new" holds what New chat uploaded before its terminal exists, moved
//           into the chat's own folder when the chat is made (adopt). Anything left in "new" for a day is deleted.
//   id:     "<chat>/<stored name>", the only thing the page ever sends back. It is checked against that exact shape, so no id can name a path outside the folder.
// Limits (build choice): 25 MB a file, 10 files a message, a name of at most 100 characters (the page shows the same numbers, web/src/lib/fileAttach.js).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAX_FILE_BYTES = 25 * 1024 * 1024, MAX_FILES = 10, MAX_NAME = 100;
const NEW_TTL_MS = 24 * 3600 * 1000;
export const CHAT_RE = /^(t\d{1,8}|new)$/;
const STORED_RE = /^\d{10,15}-[0-9a-f]{6}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const ID_RE = /^(t\d{1,8}|new)\/(\d{10,15}-[0-9a-f]{6}-[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/;

/** "12.4 MB" / "830 KB" / "12 bytes": the size in the words the page uses too. */
export function sizeWords(n: number): string {
  if (n >= 1024 * 1024) return (Math.round((n / (1024 * 1024)) * 10) / 10) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + (n === 1 ? " byte" : " bytes");
}

/**
 * A file name the person gave, made safe to store on any system: only the last part of a path (a "..\\..\\x" or "/etc/passwd" keeps just "x" / "passwd"), accents
 * dropped, anything but letters, digits, dot, dash and underscore made "_" (spaces too: a path with no spaces is easier for the CLI), no dot first, at most 100
 * characters with the extension kept. Nothing left: "file".
 */
export function safeName(raw: unknown): string {
  let s = String(raw == null ? "" : raw).replace(/[\x00-\x1f\x7f]/g, "");
  s = s.split(/[\\/]/).pop() || "";
  s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  s = s.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_").replace(/\.{2,}/g, ".");
  const bare = /^[._-]*(\.[A-Za-z0-9]{1,12})$/.exec(s); if (bare) return "file" + bare[1];      // nothing usable before the extension (".env", "日本語.txt"): "file.env", "file.txt"
  s = s.replace(/^[._-]+/, "").replace(/[._]+$/, "");
  if (!s) return "file";
  if (s.length > MAX_NAME) {
    const dot = s.lastIndexOf("."), ext = dot > 0 && s.length - dot <= 12 ? s.slice(dot) : "";
    s = s.slice(0, MAX_NAME - ext.length).replace(/[._-]+$/, "") + ext;
  }
  return s;
}
/** The name the page shows for a stored file: the stored name without its time and random part. */
export const shownName = (stored: string) => String(stored).replace(/^\d{10,15}-[0-9a-f]{6}-/, "");

export function createFiles(o: { dataDir: string; now?: () => number; bad: (msg: string, code?: string) => Error; log?: (s: string) => void }) {
  const { dataDir, bad } = o, now = o.now || Date.now, log = o.log || (() => {});
  const root = path.join(dataDir, "term-files");
  const dirOf = (chat: string) => path.join(root, chat);
  let prunedAt = 0;
  // What New chat uploaded and never sent: gone after a day (checked at most once an hour, on an upload).
  function pruneNew() {
    if (now() - prunedAt < 3600 * 1000) return; prunedAt = now();
    let names: string[] = []; try { names = fs.readdirSync(dirOf("new")); } catch { return; }
    for (const n of names) { if (!STORED_RE.test(n)) continue; const f = path.join(dirOf("new"), n); try { if (now() - fs.statSync(f).mtimeMs > NEW_TTL_MS) fs.unlinkSync(f); } catch { /* gone already */ } }
  }
  /** Save one upload. chat: "t<N>" or "new". Returns { id, name, size, path }. */
  function save(chat: string, rawName: unknown, buf: Buffer) {
    if (!CHAT_RE.test(String(chat))) throw bad("chat must be a terminal id or new");
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad("That file is empty.");
    if (buf.length > MAX_FILE_BYTES) throw bad("That file is " + sizeWords(buf.length) + ". The limit is " + sizeWords(MAX_FILE_BYTES) + " a file.", "too_large");
    const name = safeName(rawName), stored = now() + "-" + crypto.randomBytes(3).toString("hex") + "-" + name;
    const dir = dirOf(chat), f = path.join(dir, stored);
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, buf, { flag: "wx" }); }
    catch (e) { try { fs.unlinkSync(f); } catch { /* nothing written */ } throw bad("could not save the file: " + String((e && (e as Error).message) || e).slice(0, 200), "failed"); }
    if (chat === "new") pruneNew();
    return { id: chat + "/" + stored, name, size: buf.length, path: f };
  }
  /** The absolute path of a stored file by its id, or null (a bad shape, another chat's file, gone). */
  function pathOf(id: unknown, chat?: string): string | null {
    const m = ID_RE.exec(String(id || "")); if (!m) return null;
    if (chat && m[1] !== chat) return null;
    const f = path.join(dirOf(m[1]!), m[2]!);
    if (path.dirname(f) !== dirOf(m[1]!)) return null;
    try { if (!fs.statSync(f).isFile()) return null; } catch { return null; }
    return f;
  }
  /** The files a message names, all of them this chat's: their paths, in order. Throws (nothing sent) when one is bad or gone. */
  function resolve(chat: string, ids: unknown): string[] {
    if (ids == null) return [];
    if (!Array.isArray(ids)) throw bad("files must be a list");
    if (ids.length > MAX_FILES) throw bad("at most " + MAX_FILES + " files a message");
    const out: string[] = [];
    for (const id of ids) { const f = pathOf(id, chat); if (!f) throw bad("an attached file is missing (upload it again)"); if (!out.includes(f)) out.push(f); }
    return out;
  }
  /** New chat: move its "new/..." uploads into the chat's own folder. All or nothing: a failure puts back what moved and throws. */
  function adopt(tid: string, ids: unknown): string[] {
    const from = resolve("new", ids), dir = dirOf(tid), moved: [string, string][] = [];
    try {
      if (from.length) fs.mkdirSync(dir, { recursive: true });
      for (const f of from) { const to = path.join(dir, path.basename(f)); fs.renameSync(f, to); moved.push([f, to]); }
    } catch (e) {
      for (const [a, b] of moved) { try { fs.renameSync(b, a); } catch { /* left in the chat's folder */ } }
      throw bad("could not move the attached files: " + String((e && (e as Error).message) || e).slice(0, 200), "failed");
    }
    return moved.map(([, b]) => b);
  }
  /** The chip's ✕ before the message went: the upload is deleted. Only a file of the given chat (or of New chat). */
  function remove(id: unknown, chat?: string): boolean {
    const f = pathOf(id, chat); if (!f) return false;
    try { fs.unlinkSync(f); return true; } catch (e) { log("term files: could not remove " + f + ": " + (e as Error).message); return false; }
  }
  /** The prompt: the file lines, then the rest (images and text). */
  const withFiles = (files: string[], body: string) => (files.map((f) => "[file: " + f + "]").join("\n") + (files.length && body ? "\n" : "") + body).trim();
  return { save, pathOf, resolve, adopt, remove, withFiles, dirOf };
}
