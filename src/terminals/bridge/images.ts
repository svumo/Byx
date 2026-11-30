// Chat images: checked by the one image rule (images.js), saved as <dataDir>/term-images/<id>-<ms>-<hex>.<ext>, named in the prompt as "[image: <path>]" lines (Claude reads
// the files from disk), and served back to the page by exactly that name shape.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import IMG from "../../../images.js";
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
  return { checkedImages, saveImages, withImages, adoptImages };
}
