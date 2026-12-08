// Chat images: checked by the one image rule (images.js), saved as <dataDir>/term-images/<id>-<ms>-<hex>.<ext>, named in the prompt as "[image: <path>]" lines (Claude reads
// the files from disk), and served back to the page by exactly that name shape. A tool's pictures (a Read of a .png, an MCP screenshot: src/terminals/transcript/base.ts
// resultImages) are saved into the same folder by saveToolImage and served by the same route, so the page never gets a data: URL.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import IMG from "../../../server/images.js";
import { imagesDirOf } from "../imagesDir.ts";

export const IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
type Checked = { mimeType: string; buf: Buffer }[];

export function createImages(o: { dataDir: string; now: () => number; bad: (msg: string, code?: string) => Error }) {
  const { dataDir, now, bad } = o;
  function checkedImages(images: unknown): Checked { try { return IMG.checkImages(images) as Checked; } catch (e) { throw bad((e as Error).message); } }       // the one image rule (images.js)
  function saveImages(id: string, images: unknown, already?: Checked | null): string[] {
    const checked = already || checkedImages(images);
    const dir = imagesDirOf(dataDir), out: string[] = [];
    try {
      for (const im of checked) {
        fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, id + "-" + now() + "-" + crypto.randomBytes(3).toString("hex") + "." + IMAGE_TYPES[im.mimeType]); fs.writeFileSync(f, im.buf); out.push(f);
      }
    } catch (e) { for (const f of out) { try { fs.unlinkSync(f); } catch { /* already gone */ } } throw bad("could not save the images: " + String((e && (e as Error).message) || e).slice(0, 200), "failed"); }
    return out;
  }
  const withImages = (files: string[], text: string) => (files.map((f) => "[image: " + f + "]").join("\n") + (files.length && text ? "\n" : "") + text).trim();   // Claude reads the files from disk: the prompt names them
  /** New chat: its "new-..." images take the chat's id once the terminal has one (so they go with the chat when it is removed). A file that cannot be renamed keeps its name. */
  const adoptImages = (id: string, files: string[]) => files.map((f) => {
    const base = path.basename(f); if (!base.startsWith("new-")) return f;
    const to = path.join(path.dirname(f), id + base.slice(3));
    try { fs.renameSync(f, to); return to; } catch { return f; }
  });
  /**
   * A picture a tool returned in chat `id`'s transcript (already checked by the reader: png, jpeg, gif or webp by its bytes, within images.js's size limit) -> the file name
   * the page asks for, or null. Named by its content, in the shape the route and removeChatImages know (<id>-<digits>-<six hex>.<ext>, the digits and hex both from its
   * SHA-256), so reading the transcript again (a reconnect, a restart) finds the file already there and writes nothing; it goes with the chat when the chat is removed.
   * Written to a temporary name first and renamed, so the route never serves half a file.
   */
  function saveToolImage(id: string, buf: Buffer, mimeType: string): string | null {
    const ext = IMAGE_TYPES[mimeType]; if (!ext || !dataDir || !/^t\d{1,8}$/.test(id)) return null;
    const h = crypto.createHash("sha256").update(buf).digest("hex"), name = id + "-" + parseInt(h.slice(0, 12), 16) + "-" + h.slice(12, 18) + "." + ext;
    const dir = imagesDirOf(dataDir), f = path.join(dir, name);
    try { if (fs.statSync(f).size === buf.length) return name; } catch { /* not saved yet */ }
    const tmp = f + ".part-" + crypto.randomBytes(3).toString("hex");
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(tmp, buf); fs.renameSync(tmp, f); return name; }
    catch { try { fs.unlinkSync(tmp); } catch { /* nothing written */ } return null; }
  }
  return { checkedImages, saveImages, withImages, adoptImages, saveToolImage };
}
