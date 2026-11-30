// Where chat images live, in one place: <data folder>/term-images, next to term-files (bridge/images.ts saves them, bridge/http.ts serves them, a Copilot terminal
// is given the folder with --add-dir). The data folder is the server's (BYX_DATA, src/platform/dirs.ts "data"), not the terminals' own store folder
// (<data>/terminals, or BYX_TERMINALS_DIR): an earlier build gave Copilot <terminals>/term-images, a folder nothing saved to, so Copilot asked for path access on
// every pasted picture and an empty term-images folder showed up under terminals. moveStrayImages carries anything in that old folder over (v2/index.js, at start).
// A chat's images go when the chat is removed (src/terminals/index.ts remove): only the chat view shows them, and a removed chat has none.
import fs from "node:fs";
import path from "node:path";

export const IMAGES_FOLDER = "term-images";
/** A chat image's file name: the chat id ("new" before the terminal had one), the time, six hex digits, an image extension. */
export const IMG_FILE = /^([A-Za-z0-9]+)-\d+-[0-9a-f]{6}\.(png|jpg|webp|gif)$/;
/** The images folder of a data folder. */
export const imagesDirOf = (dataDir: string): string => path.join(dataDir, IMAGES_FOLDER);

/** Delete chat `id`'s images (only names of that exact shape). Returns how many went. */
export function removeChatImages(dir: string, id: string): number {
  let names: string[] = []; try { names = fs.readdirSync(dir); } catch { return 0; }
  let n = 0;
  for (const f of names) { const m = IMG_FILE.exec(f); if (!m || m[1] !== id) continue; try { fs.unlinkSync(path.join(dir, f)); n++; } catch { /* gone already */ } }
  return n;
}

/**
 * Move the chat images in `from` (the old, wrong folder) into `to`; a name already there is left where it is. The old folder is removed once it is empty.
 * Same folder, or none: nothing. Returns how many moved.
 */
export function moveStrayImages(from: string, to: string, log: (s: string) => void = () => {}): number {
  if (path.resolve(from) === path.resolve(to)) return 0;
  let names: string[] = []; try { names = fs.readdirSync(from); } catch { return 0; }
  let n = 0;
  for (const f of names) {
    if (!IMG_FILE.test(f)) continue;
    const a = path.join(from, f), b = path.join(to, f);
    if (fs.existsSync(b)) continue;
    try { fs.mkdirSync(to, { recursive: true }); try { fs.renameSync(a, b); } catch { fs.copyFileSync(a, b); fs.unlinkSync(a); } n++; }      // another drive: copy, then delete
    catch (e) { log("term images: could not move " + a + ": " + (e as Error).message); }
  }
  try { if (!fs.readdirSync(from).length) fs.rmdirSync(from); } catch { /* not empty, or gone */ }
  if (n) log("term images: moved " + n + " from " + from + " to " + to);
  return n;
}
