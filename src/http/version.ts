// The front-end's version, worked out once when the server starts: nothing watches the files.
// It is a hash of what a deploy changes in the console build (public/v2, written by server/build-console.js):
//   - the console page, public/v2/index.html, byte for byte (it names the current script and style files)
//   - the other files at the top of public/v2 (sw.js, theme-init.js: fixed names, so their content counts)
//   - the names of the files under public/v2/assets (Vite puts a hash of each file's content in its name)
// A deploy restarts the server. A page from the old build reconnects, is sent a "ver" it has not seen and reloads (web/src/app.js);
// /ver and the <meta name="ver"> stamp on html pages carry the same value. The value is decimal digits only (as the old mtime was).
// With no build at all it is the hash of nothing, a fixed value.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const list = (dir: string, rel = ""): string[] => {
  let out: string[] = [];
  let names: fs.Dirent[];
  try { names = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of names) {
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) out = out.concat(list(dir, r)); else if (e.isFile()) out.push(r);
  }
  return out;
};

export function frontVersion(pub: string): string {
  const v2 = path.join(pub, "v2"), h = crypto.createHash("sha256");
  const read = (f: string): Buffer | null => { try { return fs.readFileSync(path.join(v2, f)); } catch { return null; } };
  const page = read("index.html");
  h.update("index.html\0"); if (page) h.update(page);
  let top: fs.Dirent[] = [];
  try { top = fs.readdirSync(v2, { withFileTypes: true }); } catch { /* no build */ }
  for (const e of top.filter((x) => x.isFile() && x.name !== "index.html").map((x) => x.name).sort()) { h.update("\0file\0" + e + "\0"); h.update(read(e) || Buffer.alloc(0)); }
  for (const n of list(path.join(v2, "assets")).sort()) h.update("\0asset\0" + n);
  return String(parseInt(h.digest("hex").slice(0, 12), 16));      // 48 bits as a decimal number: safe in a double, and digits only
}
